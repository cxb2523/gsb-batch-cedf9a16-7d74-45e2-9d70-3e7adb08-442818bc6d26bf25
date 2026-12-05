import { describe, test, expect } from 'bun:test';
import { f32 } from 'murow/core/binary-codec';
import { defineComponent, World, type Entity } from 'murow/ecs';
import { networked } from '../../components/sync-spec';
import { LagCompensation } from './lag-compensation';

const Position = defineComponent('Position', {
    schema: { x: f32, y: f32 },
    sync: networked({ rate: 'every-tick', interest: 'global', interp: 'lerp' }),
});

const Velocity = defineComponent('Velocity', {
    schema: { vx: f32, vy: f32 },
    sync: networked({ rate: 'every-tick', interest: 'global', interp: 'lerp' }),
});

function makeWorld(maxEntities = 64): World {
    return new World({ maxEntities, components: [Position, Velocity] });
}

/** Write a component field directly and mark it dirty, like a real system would. */
function setPos(world: World, e: Entity, x: number, y: number): void {
    const p = world.fields(Position);
    p.x[e] = x;
    p.y[e] = y;
    world.markDirty(e, Position.__worldIndex!);
}

describe('LagCompensation', () => {
    test('rewinds to the requested tick and restores afterwards', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        const T = 8;
        for (let t = 1; t <= T; t++) {
            setPos(world, e, t, t * 10);
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        // Inside the rewind, the entity reads the historical state...
        const seen = plugin.rewind(3, () => ({ ...world.get(e, Position) }));
        expect(seen.x).toBe(3);
        expect(seen.y).toBe(30);

        // ...and the live state is restored once the callback returns.
        const live = world.get(e, Position);
        expect(live.x).toBe(T);
        expect(live.y).toBe(T * 10);
    });

    test('restores every tweaked component', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });
        world.add(e, Velocity, { vx: 1, vy: 1 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position, Velocity] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 6; t++) {
            setPos(world, e, t, t);
            const v = world.fields(Velocity);
            v.vx[e] = t * 2;
            v.vy[e] = t * 3;
            world.markDirty(e, Velocity.__worldIndex!);
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        const inside = plugin.rewind(4, () => ({
            p: { ...world.get(e, Position) },
            v: { ...world.get(e, Velocity) },
        }));
        expect(inside.p.x).toBe(4);
        expect(inside.v.vx).toBe(8);
        expect(inside.v.vy).toBe(12);

        const p = world.get(e, Position);
        const v = world.get(e, Velocity);
        expect(p.x).toBe(6);
        expect(v.vx).toBe(12);
    });

    test('picks the nearest record when the exact tick is unavailable', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 5; t++) {
            setPos(world, e, t * 100, 0);
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        // Tick 2 is behind the history window only if it was pruned; with a
        // 500ms window nothing is pruned here, so query a tick that exists.
        const exact = plugin.rewind(2, () => world.get(e, Position).x);
        expect(exact).toBe(200);

        // Out-of-range tick clamps to the nearest retained record rather than
        // throwing, and still restores afterwards.
        const nearest = plugin.rewind(999, () => world.get(e, Position).x);
        expect(nearest).toBe(500);
        expect(world.get(e, Position).x).toBe(500);
    });

    test('falls back to recording all entities when nothing is dirty', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });
        world.clearAllDirty();

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 4; t++) {
            const p = world.fields(Position);
            p.x[e] = t * 7; // direct write, deliberately no markDirty
            p.y[e] = 0;
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        const v = plugin.rewind(2, () => world.get(e, Position).x);
        expect(v).toBe(14);
        expect(world.get(e, Position).x).toBe(28);
    });

    test('is a pass-through when nothing has been recorded', () => {
        const world = makeWorld();
        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        let ran = false;
        const out = plugin.rewind(3, () => {
            ran = true;
            return 42;
        });
        expect(ran).toBe(true);
        expect(out).toBe(42);
    });

    test('restores the live state of every entity when the callback throws', () => {
        const world = makeWorld();
        const a = world.spawn();
        const b = world.spawn();
        world.add(a, Position, { x: 0, y: 0 });
        world.add(b, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        const T = 6;
        for (let t = 1; t <= T; t++) {
            setPos(world, a, t * 10, t);
            setPos(world, b, t * 20, t * 2);
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        expect(() =>
            plugin.rewind(3, () => {
                expect(world.get(a, Position).x).toBe(30);
                expect(world.get(b, Position).x).toBe(60);
                throw new Error('callback failed');
            }),
        ).toThrow('callback failed');

        // The finally restore runs for every saved entity, not just the first.
        expect(world.get(a, Position).x).toBe(T * 10);
        expect(world.get(a, Position).y).toBe(T);
        expect(world.get(b, Position).x).toBe(T * 20);
        expect(world.get(b, Position).y).toBe(T * 2);
    });

    test('does not write fields to or resurrect an entity destroyed before the rewind', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 4; t++) {
            setPos(world, e, t * 10, t);
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        const fieldX = world.fields(Position).x;
        world.despawn(e);
        expect(world.isAlive(e)).toBe(false);
        // Despawn clears the SoA fields; a stale rewind must not repopulate them.
        expect(fieldX[e]).toBe(0);

        let observedAlive = true;
        let observedHas = true;
        plugin.rewind(2, () => {
            observedAlive = world.isAlive(e);
            observedHas = world.has(e, Position);
        });

        expect(observedAlive).toBe(false);
        expect(observedHas).toBe(false);
        expect(world.isAlive(e)).toBe(false);
        expect(world.has(e, Position)).toBe(false);
        expect(fieldX[e]).toBe(0);
    });

    test('does not apply a destroyed incarnation history to an id reused by a new entity', () => {
        const world = makeWorld();
        const old = world.spawn();
        world.add(old, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 4; t++) {
            setPos(world, old, t * 100, t);
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }
        expect(old).toBe(0);

        // The old incarnation is destroyed and the same id is recycled.
        world.despawn(old);
        const next = world.spawn();
        expect(next).toBe(old);
        world.add(next, Position, { x: 9999, y: 7777 });
        setPos(world, next, 9999, 7777);
        plugin.onTick(world, 1 / 20);
        world.clearAllDirty();

        // The tick-2 record belongs to the destroyed incarnation; the reused
        // id must keep the new entity's live state inside the callback.
        const insideX = plugin.rewind(2, () => world.get(next, Position).x);
        expect(insideX).toBe(9999);
        expect(world.get(next, Position).x).toBe(9999);
        expect(world.get(next, Position).y).toBe(7777);

        // The new incarnation's own record still rewinds and restores normally.
        const own = plugin.rewind(5, () => world.get(next, Position).x);
        expect(own).toBe(9999);
        expect(world.get(next, Position).x).toBe(9999);
    });

    test('recognizes a destroyed incarnation when rewind runs before the next tick', () => {
        const world = makeWorld();
        const old = world.spawn();
        world.add(old, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 3; t++) {
            setPos(world, old, t * 100, t);
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        // Churn happens after the last recorded tick and no onTick runs before
        // the rewind: despawn the old incarnation and recycle the same id.
        world.despawn(old);
        const next = world.spawn();
        expect(next).toBe(old);
        world.add(next, Position, { x: 4242, y: 9 });

        const insideX = plugin.rewind(2, () => world.get(next, Position).x);
        expect(insideX).toBe(4242);
        expect(world.get(next, Position).x).toBe(4242);
        expect(world.get(next, Position).y).toBe(9);
    });

    test('stays incarnation-consistent when the world flushes its despawn log', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 3; t++) {
            setPos(world, e, t * 100, t);
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        // Within tick 4 the old incarnation is destroyed and its id recycled;
        // the plugin records the new incarnation, then the server flushes the
        // despawn log the way sendSnapshots does after plugin ticks.
        world.despawn(e);
        const next = world.spawn();
        expect(next).toBe(e);
        world.add(next, Position, { x: 5000, y: 1 });
        setPos(world, next, 5000, 1);
        plugin.onTick(world, 1 / 20);
        world.clearAllDirty();
        world.flushDespawned();

        // The tick-2 record belongs to the flushed-away old incarnation.
        const oldInside = plugin.rewind(2, () => world.get(next, Position).x);
        expect(oldInside).toBe(5000);
        expect(world.get(next, Position).x).toBe(5000);

        // The new incarnation's tick-4 record is still addressable and restores.
        const newInside = plugin.rewind(4, () => world.get(next, Position).x);
        expect(newInside).toBe(5000);
        expect(world.get(next, Position).x).toBe(5000);
    });

    test('records only live entities when a despawn left a stale dirty bit', () => {
        const world = makeWorld();
        const dead = world.spawn();
        const live = world.spawn();
        world.add(dead, Position, { x: 0, y: 0 });
        world.add(live, Position, { x: 0, y: 0 });

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        setPos(world, dead, 100, 1);
        setPos(world, live, 200, 2);
        plugin.onTick(world, 1 / 20);
        world.clearAllDirty();

        // Mark both dirty, then despawn `dead` without clearing the dirty bitmap.
        setPos(world, dead, 111, 11);
        setPos(world, live, 202, 22);
        world.despawn(dead);
        plugin.onTick(world, 1 / 20);
        world.clearAllDirty();

        const seen = plugin.rewind(2, () => ({
            liveX: world.get(live, Position).x,
            deadAlive: world.isAlive(dead),
        }));
        expect(seen.liveX).toBe(202);
        expect(seen.deadAlive).toBe(false);
        expect(world.get(live, Position).x).toBe(202);
        expect(world.isAlive(dead)).toBe(false);
    });

    test('falls back to full recording of every entity when the dirty union is empty', () => {
        const world = makeWorld();
        const a = world.spawn();
        const b = world.spawn();
        world.add(a, Position, { x: 0, y: 0 });
        world.add(b, Position, { x: 0, y: 0 });
        world.clearAllDirty();

        const plugin = new LagCompensation({ tickRate: 20, historyMs: 500, components: [Position] });
        plugin.onMount({ world } as any);

        for (let t = 1; t <= 4; t++) {
            const p = world.fields(Position);
            p.x[a] = t * 7; // direct writes, deliberately no markDirty
            p.y[a] = t;
            p.x[b] = t * 13;
            p.y[b] = t * 2;
            plugin.onTick(world, 1 / 20);
            world.clearAllDirty();
        }

        const historical = plugin.rewind(2, () => ({
            a: { ...world.get(a, Position) },
            b: { ...world.get(b, Position) },
        }));
        expect(historical.a.x).toBe(14);
        expect(historical.a.y).toBe(2);
        expect(historical.b.x).toBe(26);
        expect(historical.b.y).toBe(4);

        expect(world.get(a, Position).x).toBe(28);
        expect(world.get(b, Position).x).toBe(52);
    });

    test('keeps exact and nearest tick lookup and state restore across ring wrap', () => {
        const world = makeWorld();
        const e = world.spawn();
        world.add(e, Position, { x: 0, y: 0 });

        // ringSize = ceil((100 / 1000) * 10) + 1 = 2, so the ring wraps early.
        const plugin = new LagCompensation({ tickRate: 10, historyMs: 100, components: [Position] });
        plugin.onMount({ world } as any);

        const T = 8;
        for (let t = 1; t <= T; t++) {
            setPos(world, e, t * 100, t);
            plugin.onTick(world, 0.1);
            world.clearAllDirty();
        }

        // Retained newest ticks are 7 and 8; exact lookups still hit.
        expect(plugin.rewind(8, () => world.get(e, Position).x)).toBe(800);
        expect(plugin.rewind(7, () => world.get(e, Position).x)).toBe(700);

        // Tick 1 was pruned: the nearest retained record is tick 7.
        const seen = plugin.rewind(1, () => world.get(e, Position).x);
        expect(seen).toBe(700);

        // Every rewind restores the latest live values, including after wrap reuse.
        expect(world.get(e, Position).x).toBe(T * 100);
        expect(world.get(e, Position).y).toBe(T);
    });
});
