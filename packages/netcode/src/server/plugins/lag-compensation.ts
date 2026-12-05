import { RingStore } from 'murow/core/ring';
import type { Component, Entity, World } from 'murow/ecs';
import type { ServerPlugin } from './plugin';

export interface LagCompensationOptions {
    /** Plugin identifier. Default `'lag-compensation'`. */
    name?: string;
    /** How far back to keep state history (ms). Default 500. */
    historyMs?: number;
    /** Tick rate of the simulation; used to size the ring buffer. */
    tickRate: number;
    /** Components whose history is recorded for rewind. */
    components: Component<any>[];
}

/** Record header: tick u32 | entryCount u32, then packed entries. */
const HEADER_BYTES = 8;

/** Per-entry prefix before the presence mask: entity id then incarnation token. */
const ENTRY_EID_BYTES = 4;
const ENTRY_INCARNATION_BYTES = 4;
const ENTRY_PREFIX_BYTES = ENTRY_EID_BYTES + ENTRY_INCARNATION_BYTES;

/** Entities a freshly-allocated record can hold before it has to grow. */
const INITIAL_ENTITIES = 64;

/**
 * A single recorded tick, held as one flat binary buffer:
 *
 *   [ tick u32 ][ entryCount u32 ]
 *   for each entry: [ entityId u32 ][ incarnation u32 ][ presence mask + packed fields ]
 *
 * The bytes after the two-word entry prefix are exactly `world.writeEntity`'s
 * layout, so recording a tick and restoring one are a single zero-allocation
 * pass each. The incarnation token distinguishes an entity from a later spawn
 * that recycled the same numeric id after the original was destroyed. Records
 * grow on demand and are then reused across the ring forever.
 */
interface HistoryRecord {
    tick: number;
    bytes: Uint8Array;
    dv: DataView;
}

function maskWords(count: number): number {
    return (count + 31) >>> 5;
}

/**
 * Records the configured components every tick for `historyMs` worth of
 * records. `rewind(clientTick, fn)` overlays the historical state for the
 * duration of `fn`, then restores.
 *
 * The history is stored as a ring of preallocated binary records rather than
 * per-tick `Map`s of cloned objects. Recording uses `world.writeEntity` and
 * restoring writes straight into the world's SoA arrays, both into
 * caller-owned `DataView`s, so the per-entity record and restore passes allocate
 * nothing. Lifecycle bookkeeping uses preallocated per-id arrays and reads the
 * World's despawn log. Records only allocate when the recorded entity set
 * outgrows them, after which the same buffers are reused for the life of the
 * plugin.
 */
export class LagCompensation implements ServerPlugin {
    readonly name: string;
    readonly historyMs: number;
    readonly tickRate: number;
    private components: Component<any>[];
    private ringSize: number;
    private currentTick = 0;
    private world: World | null = null;

    /** Preallocated record ring; `push()` recycles the oldest on wrap. */
    private ring!: RingStore<HistoryRecord>;
    /** Bytes per entity entry, worst case (eid + incarnation + full mask + fields). */
    private entryStride = ENTRY_PREFIX_BYTES;
    private words = 1;
    private scratch = new Uint8Array(0);
    private scratchDv = new DataView(new ArrayBuffer(0));

    // Per-component field access, hoisted at mount so restore is a direct
    // typed-array write (no `world.get`/`world.update`, no update object).
    private cNames: string[][] = [];
    private cSchemas: Record<string, any>[] = [];
    private cArrays: Record<string, any>[] = [];

    // Reused scratch for the dirty-entity union (no Set, no array churn).
    private seen = new Uint8Array(0);
    private dirtyEids = new Uint32Array(0);
    private dirtyCount = 0;

    /** Current incarnation token per entity id; bumped on each despawn log event. */
    private incarnation = new Uint32Array(0);
    /** Number of World despawn-log entries already consumed in the current log. */
    private despawnCursor = 0;
    /** Mirror of the consumed log prefix, used to detect a flushed/reset log. */
    private consumedDespawns = new Uint32Array(0);

    constructor(opts: LagCompensationOptions) {
        this.name = opts.name ?? 'lag-compensation';
        this.historyMs = opts.historyMs ?? 500;
        this.tickRate = opts.tickRate;
        this.components = opts.components;
        this.ringSize = Math.ceil((this.historyMs / 1000) * this.tickRate) + 1;
    }

    onMount(server: any): void {
        const world: World = server.world;
        this.world = world;

        for (const c of this.components) {
            if (c.__worldIndex === undefined) {
                throw new Error(
                    `LagCompensation: component "${c.name}" is not registered in the world.`,
                );
            }
        }

        this.words = maskWords(this.components.length);
        let fieldBytes = 0;
        for (const c of this.components) {
            fieldBytes += c.size;
            this.cNames.push(c.fieldNames as string[]);
            this.cSchemas.push(c.schema as Record<string, any>);
            this.cArrays.push(world.fields(c) as Record<string, any>);
        }
        this.entryStride = ENTRY_PREFIX_BYTES + this.words * 4 + fieldBytes;

        const maxEntities = world.getMaxEntities();
        this.seen = new Uint8Array(maxEntities);
        this.dirtyEids = new Uint32Array(maxEntities);
        this.incarnation = new Uint32Array(maxEntities);
        this.consumedDespawns = new Uint32Array(maxEntities);
        this.despawnCursor = 0;

        const initial = HEADER_BYTES + Math.min(maxEntities, INITIAL_ENTITIES) * this.entryStride;
        this.ring = new RingStore<HistoryRecord>({ capacity: this.ringSize, create: () => makeRecord(initial) });
        this.ensureScratch(initial);
    }

    onTick(_world: World, _dt: number): void {
        const world = this.world;
        if (world === null) return;
        this.currentTick++;

        // Consume despawns since the previous tick so a recycled id starts a
        // fresh incarnation before this tick's records are written.
        this.syncIncarnations(world);

        // Union of entities dirty for any configured component. Dead ids left
        // in the dirty bitmap by despawn are excluded while collecting.
        this.collectDirty(world);
        // Dirty tracking can be empty when a component is written outside the
        // tracked paths; fall back to recording everything, as before.
        if (this.dirtyCount === 0) this.collectAll(world);

        const count = this.dirtyCount;
        const record = this.ring.get(this.ring.push());
        this.ensureRecord(record, count);
        record.tick = this.currentTick;
        const dv = record.dv;
        dv.setUint32(0, this.currentTick, true);

        let off = HEADER_BYTES;
        let written = 0;
        for (let i = 0; i < count; i++) {
            const e = this.dirtyEids[i];
            // Gate at the write site: a record stores only entities that are
            // alive at the moment the tick is recorded.
            if (!world.isAlive(e)) continue;
            dv.setUint32(off, e, true);
            dv.setUint32(off + ENTRY_EID_BYTES, this.incarnation[e], true);
            off += ENTRY_PREFIX_BYTES;
            off = world.writeEntity(e, this.components, dv, off);
            written++;
        }
        dv.setUint32(4, written, true);
    }

    rewind<T>(clientTick: number, fn: () => T): T {
        const world = this.world;
        if (world === null) return fn();

        // Catch up on despawns that happened after the last recorded tick so
        // destroyed or recycled incarnations are recognized before overlay.
        this.syncIncarnations(world);

        const slot = this.findRecord(clientTick);
        if (slot === -1) return fn();

        const record = this.ring.get(slot);
        const count = record.dv.getUint32(4, true);
        if (count === 0) return fn();

        this.ensureScratch(HEADER_BYTES + count * this.entryStride);
        const sdv = this.scratchDv;

        // Save the current live state of every entry that still names the same
        // live incarnation, then overlay the recorded historical state in the
        // same pass. Entries whose entity was destroyed (or whose id was
        // recycled) are skipped and never written to the world.
        let foff = HEADER_BYTES;
        let soff = HEADER_BYTES;
        let saved = 0;
        try {
            for (let i = 0; i < count; i++) {
                const e = record.dv.getUint32(foff, true);
                const tag = record.dv.getUint32(foff + ENTRY_EID_BYTES, true);
                foff += ENTRY_PREFIX_BYTES;

                if (!this.entryIsLive(world, e, tag)) {
                    foff = this.skipEntity(record.dv, foff);
                    continue;
                }

                // Stash the live incarnation so the finally pass can restore it.
                sdv.setUint32(soff, e, true);
                sdv.setUint32(soff + ENTRY_EID_BYTES, this.incarnation[e], true);
                soff += ENTRY_PREFIX_BYTES;
                soff = world.writeEntity(e, this.components, sdv, soff);
                saved++;

                // Overlay the historical fields for this entry.
                foff = this.readEntity(world, e, record.dv, foff);
            }
            sdv.setUint32(4, saved, true);

            return fn();
        } finally {
            // Observe despawns or id recycling performed by the callback itself,
            // then restore every saved live entry. The liveness check keeps
            // saved fields from being written back onto a dead or recycled id.
            this.syncIncarnations(world);
            let roff = HEADER_BYTES;
            for (let i = 0; i < saved; i++) {
                const e = sdv.getUint32(roff, true);
                const tag = sdv.getUint32(roff + ENTRY_EID_BYTES, true);
                roff += ENTRY_PREFIX_BYTES;
                if (this.entryIsLive(world, e, tag)) {
                    roff = this.readEntity(world, e, sdv, roff);
                } else {
                    roff = this.skipEntity(sdv, roff);
                }
            }
        }
    }

    // ——— internals ———

    private collectDirty(world: World): void {
        this.dirtyCount = 0;
        for (let i = 0; i < this.components.length; i++) {
            world.forEachDirty(this.components[i], this.addDirty);
        }
        for (let i = 0; i < this.dirtyCount; i++) this.seen[this.dirtyEids[i]] = 0;
    }

    private collectAll(world: World): void {
        this.dirtyCount = 0;
        for (let i = 0; i < this.components.length; i++) {
            const ids = world.query(this.components[i]);
            for (let j = 0; j < ids.length; j++) this.addDirty(ids[j]);
        }
        for (let i = 0; i < this.dirtyCount; i++) this.seen[this.dirtyEids[i]] = 0;
    }

    private readonly addDirty = (eid: Entity): void => {
        // Despawn does not clear the per-component dirty bitmap, so a stale
        // dirty bit can still name a destroyed id. Keep the union aligned with
        // the entities that can actually be recorded.
        if (this.world !== null && !this.world.isAlive(eid)) return;
        if (this.seen[eid]) return;
        this.seen[eid] = 1;
        this.dirtyEids[this.dirtyCount++] = eid;
    };

    /**
     * Advance per-id incarnation tokens from the World's despawn log.
     *
     * Entity ids are recycled without a generation, so a despawn event is the
     * signal that a later spawn at the same id is a new incarnation. The World
     * log is append-only until the server flushes it; consume each entry once.
     * A flush restarts the sequence at index zero, which a shorter view or a
     * changed consumed prefix reveals, so the cursor is reset rather than
     * skipping or double-counting events.
     */
    private syncIncarnations(world: World): void {
        const log = world.getDespawned();
        let cursor = this.despawnCursor;

        let reset = log.length < cursor;
        if (!reset) {
            for (let i = 0; i < cursor; i++) {
                if (log[i] !== this.consumedDespawns[i]) {
                    reset = true;
                    break;
                }
            }
        }
        if (reset) cursor = 0;

        for (let i = cursor; i < log.length; i++) {
            const e = log[i];
            this.incarnation[e] = (this.incarnation[e] + 1) >>> 0;
            this.consumedDespawns[i] = e;
        }
        this.despawnCursor = log.length;
    }

    /**
     * Whether a recorded entry still refers to the same live incarnation.
     * `world.isAlive` alone is insufficient when the numeric id was recycled.
     */
    private entryIsLive(world: World, eid: Entity, tag: number): boolean {
        return world.isAlive(eid) && this.incarnation[eid] === tag;
    }

    private findRecord(clientTick: number): number {
        const size = this.ring.size;
        const delta = this.currentTick - clientTick;
        if (delta >= 0 && delta < size) {
            const slot = this.ring.slotAt(size - 1 - delta);
            if (this.ring.get(slot).tick === clientTick) return slot;
        }
        // Gap/out-of-range: nearest retained record.
        let best = -1;
        let bestDelta = Number.MAX_SAFE_INTEGER;
        for (let i = 0; i < size; i++) {
            const slot = this.ring.slotAt(i);
            const t = this.ring.get(slot).tick;
            if (t < 0) continue;
            const d = Math.abs(t - clientTick);
            if (d < bestDelta) {
                bestDelta = d;
                best = slot;
            }
        }
        return best;
    }

    private ensureRecord(record: HistoryRecord, count: number): void {
        const required = HEADER_BYTES + count * this.entryStride;
        if (record.bytes.length >= required) return;
        record.bytes = new Uint8Array(required);
        record.dv = new DataView(record.bytes.buffer);
    }

    private ensureScratch(required: number): void {
        if (this.scratch.length >= required) return;
        this.scratch = new Uint8Array(required);
        this.scratchDv = new DataView(this.scratch.buffer);
    }

    /**
     * Overlay one entity entry from `dv` onto the world's SoA arrays.
     * Zero-allocation: reads straight into the field typed arrays and marks
     * each touched component dirty, rather than building an update object and
     * routing through `world.update`.
     */
    private readEntity(world: World, eid: Entity, dv: DataView, off: number): number {
        const comps = this.components;
        const words = this.words;
        let o = off + words * 4;
        for (let w = 0; w < words; w++) {
            const word = dv.getUint32(off + w * 4, true);
            const base = w * 32;
            const end = Math.min(base + 32, comps.length);
            for (let ci = base; ci < end; ci++) {
                const c = comps[ci];
                const names = this.cNames[ci];
                const schema = this.cSchemas[ci];
                if ((word & (1 << (ci - base))) === 0) continue;
                if (world.has(eid, c)) {
                    const arrays = this.cArrays[ci];
                    for (let fi = 0; fi < names.length; fi++) {
                        const fn = names[fi];
                        arrays[fn][eid] = schema[fn].read(dv, o);
                        o += schema[fn].size;
                    }
                    world.markDirty(eid, c.__worldIndex!);
                } else {
                    for (let fi = 0; fi < names.length; fi++) o += schema[names[fi]].size;
                }
            }
        }
        return o;
    }

    /** Advance past an entity entry without writing it (despawned entity). */
    private skipEntity(dv: DataView, off: number): number {
        const comps = this.components;
        const words = this.words;
        let o = off + words * 4;
        for (let w = 0; w < words; w++) {
            const word = dv.getUint32(off + w * 4, true);
            const base = w * 32;
            const end = Math.min(base + 32, comps.length);
            for (let ci = base; ci < end; ci++) {
                if ((word & (1 << (ci - base))) !== 0) o += comps[ci].size;
            }
        }
        return o;
    }
}

function makeRecord(size: number): HistoryRecord {
    const bytes = new Uint8Array(size);
    return { tick: -1, bytes, dv: new DataView(bytes.buffer) };
}
