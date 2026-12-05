import { DEFAULT_BODY_COLOR, radiusForMass } from "./body.js";
import { QuadTree } from "./barnesHut.js";
import {
	CollisionGrid,
	IMPACT_BOUNCE,
	IMPACT_MERGE,
	mergeOverlapping,
	ImpactLog,
	recordImpacts,
	resolveBounces,
} from "./collisions.js";
import { directAccelerations, potentialEnergy } from "./gravity.js";
import { INTEGRATORS, Workspace } from "./integrators.js";
import { createRng } from "./rng.js";
import { createState, loadState, storeState } from "./state.js";

/** @typedef {import('./body.js').Body} Body */
/** @typedef {import('./body.js').BodySpec} BodySpec */

/** @typedef {'auto' | 'direct' | 'barnes-hut'} GravitySolver */

/**
 * @typedef {object} SimulationConfig
 * @property {number} G Gravitational constant.
 * @property {string} integrator Key of {@link INTEGRATORS}.
 * @property {GravitySolver} solver
 * @property {number} theta Barnes–Hut opening angle.
 * @property {number} mergeChance Probability that two touching bodies merge, 0..1.
 * @property {number} bounceChance Probability that they bounce, 0..1; with the merge
 *   chance at most 1. Otherwise they pass through each other. Rolled once per
 *   encounter: the outcome holds while the bodies touch, and they roll again the next
 *   time they meet.
 * @property {number} restitution Bounciness of bounces, 0..1.
 * @property {number} drag Linear drag coefficient γ (velocity decays as e^(−γt)).
 * @property {boolean} adaptive Split each step into substeps when bodies accelerate hard
 *   relative to their size (e.g. while diving through another body's softened core).
 * @property {number} maxSubsteps Upper bound on substeps per step when `adaptive` (integer ≥ 1).
 */

/**
 * @typedef {object} Diagnostics
 * @property {number} bodies
 * @property {number} mass
 * @property {number} kinetic
 * @property {number} potential NaN when not computed.
 * @property {number} total NaN when the potential was not computed.
 * @property {{ x: number, y: number }} momentum
 * @property {number} angularMomentum About the origin.
 * @property {{ x: number, y: number }} centerOfMass
 */

export const GRAVITY_SOLVERS = Object.freeze(
	/** @type {Record<GravitySolver, string>} */ ({
		auto: "Auto",
		direct: "Direct O(n²)",
		"barnes-hut": "Barnes–Hut O(n log n)",
	}),
);

/**
 * Body count from which the "auto" solver switches from the exact direct sum to
 * Barnes–Hut. Below it the direct sum is about as fast, and exact.
 */
export const AUTO_BARNES_HUT_BODIES = 2000;

/**
 * Whether `solver` uses the Barnes–Hut tree for `n` bodies.
 *
 * @param {string} solver
 * @param {number} n
 */
export function usesBarnesHut(solver, n) {
	return solver === "barnes-hut" || (solver === "auto" && n >= AUTO_BARNES_HUT_BODIES);
}

/** @type {Readonly<SimulationConfig>} */
export const DEFAULT_CONFIG = Object.freeze({
	G: 1,
	integrator: "rk4",
	solver: "direct",
	theta: 0.5,
	mergeChance: 1,
	bounceChance: 0,
	restitution: 0.9,
	drag: 0,
	adaptive: false,
	maxSubsteps: 32,
});

/**
 * Accuracy parameter of the adaptive time-step criterion
 * `dt ≤ ADAPTIVE_ETA · √(r / |a|)` (minimum over bodies, r = body radius). Smaller
 * is more accurate and more expensive. The usual criterion uses the softening
 * length, which here is the sum of two radii, so 0.5 on a single radius matches
 * the customary η ≈ 0.2–0.35.
 */
export const ADAPTIVE_ETA = 0.5;

/**
 * @param {SimulationConfig} config
 * @returns {SimulationConfig}
 */
function validateConfig(config) {
	const fail = (/** @type {string} */ message) => {
		throw new RangeError(`Invalid simulation config: ${message}`);
	};
	if (!Object.hasOwn(INTEGRATORS, config.integrator))
		fail(`unknown integrator "${config.integrator}"`);
	if (!Object.hasOwn(GRAVITY_SOLVERS, config.solver)) fail(`unknown solver "${config.solver}"`);
	const isChance = (/** @type {number} */ p) => p >= 0 && p <= 1;
	if (!isChance(config.mergeChance)) fail("mergeChance must be in [0, 1]");
	if (!isChance(config.bounceChance)) fail("bounceChance must be in [0, 1]");
	if (config.mergeChance + config.bounceChance > 1 + 1e-9)
		fail("mergeChance + bounceChance must be at most 1");
	if (!(config.G > 0 && Number.isFinite(config.G))) fail("G must be a positive number");
	if (!(config.theta >= 0 && Number.isFinite(config.theta))) fail("theta must be ≥ 0");
	if (!(config.restitution >= 0 && config.restitution <= 1))
		fail("restitution must be in [0, 1]");
	if (!(config.drag >= 0 && Number.isFinite(config.drag))) fail("drag must be ≥ 0");
	if (typeof config.adaptive !== "boolean") fail("adaptive must be a boolean");
	if (!(Number.isInteger(config.maxSubsteps) && config.maxSubsteps >= 1))
		fail("maxSubsteps must be an integer ≥ 1");
	return config;
}

/** @type {number[]} */
const NO_PAIRS = [];
/**
 * Empty set of contact keys, reused when a collision pass found no pairs.
 * @type {ReadonlySet<string>}
 */
const NO_CONTACT_KEYS = new Set();
/** Outcomes of an encounter between two touching bodies. */
const MERGE = 0;
const BOUNCE = 1;
const PASS = 2;

/** Collisions kept between {@link Simulation.takeImpacts} calls (the rest are dropped). */
export const MAX_IMPACTS = 32;
/** Bounces slower than this (approach speed) are resting contact, not impacts. */
const MIN_BOUNCE_SPEED = 5;

/**
 * The simulated universe: a list of bodies plus the rules used to advance them.
 * Contains no rendering or DOM code so it can be tested and reused headlessly.
 */
export class Simulation {
	/** @type {Body[]} */
	bodies = [];
	/** Simulated time elapsed. */
	time = 0;
	/** Steps taken. */
	steps = 0;
	/**
	 * Incremented whenever bodies are added, removed or merged, so observers (e.g. the
	 * energy-drift readout) know when conserved quantities legitimately changed.
	 */
	revision = 0;
	/** Total bodies absorbed by merges. */
	mergeCount = 0;
	/** Substeps used by the most recent {@link step} (always 1 unless `adaptive`). */
	lastSubsteps = 1;
	/**
	 * Collisions since the last {@link takeImpacts}: an evenly spread sample of at most
	 * {@link MAX_IMPACTS} of them. Seeded, so runs stay reproducible.
	 */
	#impacts = new ImpactLog(MAX_IMPACTS, createRng(0x1a2b3c));
	/**
	 * Outcome of the current encounter of every pair that is touching, keyed by their
	 * ids (`"low,high"`). The same ledger is reused by every adaptive substep of an
	 * outer step; entries are dropped only when the pair separates at a step boundary,
	 * when collisions are disabled, or immediately when a referenced body is merged or
	 * removed. Seeded rolls keep runs reproducible.
	 *
	 * @type {Map<string, number>}
	 */
	#contacts = new Map();
	#collisionRng = createRng(0x5eed);

	/** @type {SimulationConfig} */
	#config;
	#state = createState();
	#workspace = new Workspace();
	#tree = new QuadTree();
	#grid = new CollisionGrid();
	#nextId = 1;
	/** Largest (|a_i| / r_i)² seen by force evaluations during the current step. */
	#stiffness = 0;
	/** Value of `#stiffness` at the end of the previous step: the estimate for the next. */
	#lastStiffness = 0;
	/** `revision` when `#lastStiffness` was measured; NaN when there is no estimate. */
	#stiffnessRevision = Number.NaN;

	/** @param {Partial<SimulationConfig>} [config] */
	constructor(config = {}) {
		this.#config = validateConfig({ ...DEFAULT_CONFIG, ...config });
	}

	/** @returns {Readonly<SimulationConfig>} */
	get config() {
		return this.#config;
	}

	/**
	 * The live encounter ledger: each key `"lowId,highId"` maps to the verdict rolled
	 * when that pair first touched ({@link MERGE}, {@link BOUNCE} or {@link PASS}).
	 * Adaptive substeps share this one map; records are removed only on separation at a
	 * step boundary, when collisions are switched off, or when a referenced body is
	 * merged or removed. The map is exposed for inspection and tests; do not mutate it.
	 *
	 * @returns {Map<string, number>}
	 */
	get contacts() {
		return this.#contacts;
	}

	/**
	 * From now on, systems big enough to benefit build the Barnes–Hut tree, evaluate
	 * forces and look for collisions on all of `pool`'s threads (sharing memory).
	 * Results are exactly the same as on one thread.
	 *
	 * @param {import('./barnesHut.js').Parallel} pool
	 */
	useThreadPool(pool) {
		this.#tree = new QuadTree(64, { shared: true });
		this.#tree.parallel = pool;
		this.#grid = new CollisionGrid({ shared: true });
		this.#grid.parallel = pool;
	}

	/** @param {Partial<SimulationConfig>} changes */
	configure(changes) {
		this.#config = validateConfig({ ...this.#config, ...changes });
		this.#stiffnessRevision = Number.NaN; // G or the solver may have changed
	}

	/**
	 * @param {BodySpec} spec
	 * @returns {Body}
	 */
	addBody({ m, x, y, vx = 0, vy = 0, color = DEFAULT_BODY_COLOR }) {
		if (!(m > 0 && Number.isFinite(m))) throw new RangeError(`mass must be positive, got ${m}`);
		for (const [name, value] of Object.entries({ x, y, vx, vy })) {
			if (!Number.isFinite(value))
				throw new RangeError(`${name} must be finite, got ${value}`);
		}
		/** @type {Body} */
		const body = { id: this.#nextId++, m, r: radiusForMass(m), x, y, vx, vy, color };
		this.bodies.push(body);
		this.revision++;
		return body;
	}

	/**
	 * @param {(body: Body) => boolean} predicate
	 * @returns {number} Number of bodies removed.
	 */
	removeWhere(predicate) {
		/** @type {Body[]} */
		const kept = [];
		/** @type {number[]} */
		const removedIds = [];
		for (const body of this.bodies) {
			if (predicate(body)) removedIds.push(body.id);
			else kept.push(body);
		}
		this.bodies = kept;
		if (removedIds.length > 0) {
			// Retired bodies must not leave encounter records behind that a later body
			// (which always receives a fresh id) could be matched against.
			this.#forgetContactsForIds(removedIds);
			this.revision++;
		}
		return removedIds.length;
	}

	/** Removes all bodies and resets the clock. */
	clear() {
		this.bodies = [];
		this.time = 0;
		this.steps = 0;
		this.mergeCount = 0;
		this.#impacts.take();
		this.#contacts.clear();
		this.revision++;
	}

	/**
	 * Returns the collisions recorded since the last call (flat records, see
	 * `IMPACT_STRIDE` in collisions.js), and forgets them.
	 */
	takeImpacts() {
		return this.#impacts.take();
	}

	/**
	 * Advances the simulation by `dt`. With `adaptive` on, the step is split into
	 * `k = clamp(⌈dt / dtNeeded⌉, 1, maxSubsteps)` equal substeps, where
	 * `dtNeeded = ADAPTIVE_ETA · √(min_i r_i / |a_i|)` is estimated from the force
	 * evaluations of the previous step. Drag and collisions are handled per substep.
	 *
	 * @param {number} dt
	 */
	step(dt) {
		if (!(dt > 0 && Number.isFinite(dt)))
			throw new RangeError(`dt must be positive, got ${dt}`);
		this.time += dt;
		this.steps++;
		this.lastSubsteps = 1;
		// A single corrupted body would spread NaN to every other body through gravity.
		this.#removeNonFinite();
		if (this.bodies.length === 0) return;

		if (!this.#config.adaptive) {
			this.#substep(dt, false);
			return;
		}
		const substeps = (this.lastSubsteps = this.#substepsFor(dt));
		this.#stiffness = 0;
		const h = dt / substeps;
		/** @type {ReadonlySet<string>} */
		let lastContactKeys = NO_CONTACT_KEYS;
		for (let k = 0; k < substeps && this.bodies.length > 0; k++) {
			// Every substep reuses the same contact ledger; the set returned is the
			// pairs this substep found, and the last one defines what is still touching.
			lastContactKeys = this.#substep(h, true);
		}
		// Discard encounters that have truly separated by the end of the outer step.
		// Temporary misses inside the substep loop never reach this prune.
		this.#pruneContacts(lastContactKeys);
		this.#lastStiffness = this.#stiffness;
	}

	/**
	 * Number of substeps `dt` needs, seeding the stiffness estimate with one extra
	 * force evaluation when bodies changed since it was measured.
	 *
	 * @param {number} dt
	 */
	#substepsFor(dt) {
		if (this.#stiffnessRevision !== this.revision) {
			const state = (this.#state = loadState(this.bodies, this.#state));
			const [ax, ay] = this.#workspace.take(state.n, 2);
			this.#stiffness = 0;
			this.#measuredAccelerationFn(state)(state.x, state.y, ax, ay);
			this.#lastStiffness = this.#stiffness;
		}
		// (|a| / r)² → dtNeeded = η / √(|a| / r) = η · (|a| / r)²^(−1/4)
		const needed = ADAPTIVE_ETA / Math.sqrt(Math.sqrt(this.#lastStiffness));
		const k = Math.ceil(dt / needed);
		return k >= 1 ? Math.min(k, this.#config.maxSubsteps) : 1;
	}

	/**
	 * One integration step of length `h` followed by collision handling.
	 *
	 * @param {number} h
	 * @param {boolean} measure Track the stiffness of each force evaluation.
	 */
	#substep(h, measure) {
		const config = this.#config;
		const state = (this.#state = loadState(this.bodies, this.#state));

		// Drag is applied exactly (exponential decay) in two half steps around the
		// gravity step (Strang splitting), so it works with every integrator.
		applyDrag(state, config.drag, h / 2);
		INTEGRATORS[config.integrator].step(
			state,
			h,
			measure ? this.#measuredAccelerationFn(state) : this.#accelerationFn(state),
			this.#workspace,
		);
		applyDrag(state, config.drag, h / 2);

		/** @type {number[]} */
		let merges = NO_PAIRS;
		/**
		 * Contact keys found in this substep; returned for the step-boundary prune.
		 * @type {ReadonlySet<string>}
		 */
		let contactKeys = NO_CONTACT_KEYS;
		if (config.mergeChance + config.bounceChance === 0) {
			// Collisions disabled: no encounter records may be retained.
			this.#contacts.clear();
		} else {
			const contacts = this.#sortContacts(this.#grid.find(state));
			merges = contacts.merges;
			contactKeys = contacts.keys;
			if (contacts.bounces.length > 0) {
				// Resting contacts touch every step; only real hits are worth reporting.
				const { bounces } = contacts;
				recordImpacts(state, bounces, IMPACT_BOUNCE, this.#impacts, MIN_BOUNCE_SPEED);
				resolveBounces(state, bounces, config.restitution);
			}
		}
		storeState(state, this.bodies);

		if (merges.length > 0) {
			recordImpacts(state, merges, IMPACT_MERGE, this.#impacts, -Infinity);
			// Collect the ids absorbed by this merge before the body list is replaced,
			// so their contact records are invalidated at once (the replacement body
			// gets a fresh id and must not inherit the old verdict).
			/** @type {Set<number>} */
			const mergedIds = new Set();
			for (let k = 0; k < merges.length; k += 2) {
				mergedIds.add(this.bodies[merges[k]].id);
				mergedIds.add(this.bodies[merges[k + 1]].id);
			}
			const result = mergeOverlapping(this.bodies, merges, () => this.#nextId++);
			this.bodies = result.bodies;
			this.#forgetContactsForIds(mergedIds);
			this.mergeCount += result.merged;
			this.revision++;
		}

		this.#removeNonFinite();
		return contactKeys;
	}

	/**
	 * Splits touching pairs into those that merge and those that bounce; the rest
	 * pass through. Each encounter is rolled when the bodies first touch and keeps its
	 * outcome while they stay in contact (so a pair can't flip from passing through to
	 * merging halfway); once they separate, their next meeting is rolled afresh.
	 *
	 * The fixed-step path runs this once per step and rebuilds the ledger from the
	 * pairs found then, exactly as before (same rolls, same RNG sequence). With
	 * adaptive substeps every substep of one outer step shares the SAME ledger and only
	 * upserts verdicts: a pair missed by one substep's overlap search (for instance
	 * right after a positional correction) keeps its outcome instead of being re-rolled.
	 * The outer step prunes pairs that are still absent in its final substep.
	 *
	 * @param {number[]} pairs From {@link findOverlappingPairs}.
	 * @returns {{ merges: number[], bounces: number[], keys: ReadonlySet<string> }}
	 */
	#sortContacts(pairs) {
		const { mergeChance, bounceChance } = this.#config;
		const adaptive = this.#config.adaptive;
		if (mergeChance >= 1 || bounceChance >= 1) {
			if (!adaptive) {
				// Deterministic verdict: no rolls, and clearing the ledger preserves the
				// historical fixed-step behavior and its random sequence.
				this.#contacts.clear();
				return mergeChance >= 1
					? { merges: pairs, bounces: NO_PAIRS, keys: NO_CONTACT_KEYS }
					: { merges: NO_PAIRS, bounces: pairs, keys: NO_CONTACT_KEYS };
			}
			// Adaptive: record the deterministic verdict in the shared ledger so the
			// inspection surface stays truthful; merge/removal invalidation and the
			// step-boundary prune still keep the ledger coherent.
			/** @type {Set<string>} */
			const keys = new Set();
			for (let k = 0; k < pairs.length; k += 2) {
				const key = this.#contactKey(
					this.bodies[pairs[k]].id,
					this.bodies[pairs[k + 1]].id,
				);
				keys.add(key);
				this.#contacts.set(key, mergeChance >= 1 ? MERGE : BOUNCE);
			}
			return mergeChance >= 1
				? { merges: pairs, bounces: NO_PAIRS, keys }
				: { merges: NO_PAIRS, bounces: pairs, keys };
		}
		/** @type {number[]} */
		const merges = [];
		/** @type {number[]} */
		const bounces = [];
		const bodies = this.bodies;
		const ledger = this.#contacts;

		if (!adaptive) {
			// One collision pass per step: rebuild the ledger from the pairs touching
			// now. Pairs absent from this set have separated and roll again next time.
			/** @type {Map<string, number>} */
			const current = new Map();
			for (let k = 0; k < pairs.length; k += 2) {
				const i = pairs[k];
				const j = pairs[k + 1];
				const key = this.#contactKey(bodies[i].id, bodies[j].id);
				let outcome = ledger.get(key);
				if (outcome === undefined) {
					const roll = this.#collisionRng();
					outcome =
						roll < mergeChance
							? MERGE
							: roll < mergeChance + bounceChance
								? BOUNCE
								: PASS;
				}
				current.set(key, outcome);
				if (outcome === MERGE) merges.push(i, j);
				else if (outcome === BOUNCE) bounces.push(i, j);
			}
			this.#contacts = current;
			return { merges, bounces, keys: new Set(current.keys()) };
		}

		// Adaptive substep: reuse the ledger shared by the whole outer step. A key seen
		// before (in an earlier substep or a previous step) keeps its verdict; only a
		// genuinely new pair consumes a roll. Keys found here feed the boundary prune.
		/** @type {Set<string>} */
		const keys = new Set();
		for (let k = 0; k < pairs.length; k += 2) {
			const i = pairs[k];
			const j = pairs[k + 1];
			const key = this.#contactKey(bodies[i].id, bodies[j].id);
			keys.add(key);
			let outcome = ledger.get(key);
			if (outcome === undefined) {
				const roll = this.#collisionRng();
				outcome =
					roll < mergeChance ? MERGE : roll < mergeChance + bounceChance ? BOUNCE : PASS;
				ledger.set(key, outcome);
			}
			if (outcome === MERGE) merges.push(i, j);
			else if (outcome === BOUNCE) bounces.push(i, j);
		}
		return { merges, bounces, keys };
	}

	/**
	 * Canonical ledger key for a pair of body ids (the smaller id first).
	 *
	 * @param {number} a
	 * @param {number} b
	 * @returns {string}
	 */
	#contactKey(a, b) {
		return a < b ? `${a},${b}` : `${b},${a}`;
	}

	/**
	 * Deletes every ledger entry naming one of `ids`. Called immediately after a
	 * merge or body removal so records of retired bodies cannot linger; replacement
	 * bodies always receive fresh ids and therefore never inherit an old verdict.
	 *
	 * @param {Iterable<number>} ids
	 */
	#forgetContactsForIds(ids) {
		if (this.#contacts.size === 0) return;
		/** @type {Set<number>} */
		const dead = ids instanceof Set ? ids : new Set(ids);
		if (dead.size === 0) return;
		for (const key of this.#contacts.keys()) {
			const comma = key.indexOf(",");
			if (dead.has(Number(key.slice(0, comma))) || dead.has(Number(key.slice(comma + 1)))) {
				this.#contacts.delete(key);
			}
		}
	}

	/**
	 * Drops ledger entries whose pair was not touching in the outer step's final
	 * substep. This is the adaptive path's only separation point: a pair missed by an
	 * intermediate substep keeps its record.
	 *
	 * @param {ReadonlySet<string>} activeKeys
	 */
	#pruneContacts(activeKeys) {
		if (this.#contacts.size === 0) return;
		for (const key of this.#contacts.keys()) {
			if (!activeKeys.has(key)) this.#contacts.delete(key);
		}
	}

	#removeNonFinite() {
		const isBroken = (/** @type {Body} */ b) =>
			!Number.isFinite(b.x) ||
			!Number.isFinite(b.y) ||
			!Number.isFinite(b.vx) ||
			!Number.isFinite(b.vy);
		// Scan first so the common, healthy case allocates nothing.
		if (this.bodies.some(isBroken)) this.removeWhere(isBroken);
	}

	/**
	 * @param {import('./state.js').State} state
	 * @returns {import('./integrators.js').AccelerationFn}
	 */
	#accelerationFn(state) {
		const { G, theta } = this.#config;
		if (usesBarnesHut(this.#config.solver, state.n)) {
			const tree = this.#tree;
			return (x, y, ax, ay) => {
				tree.build(state, x, y);
				tree.accelerations(state, x, y, ax, ay, G, theta);
			};
		}
		return (x, y, ax, ay) => directAccelerations(state, x, y, ax, ay, G);
	}

	/**
	 * {@link #accelerationFn} that also records the largest (|a_i| / r_i)² it produces
	 * in `#stiffness`, so the next step can choose its substep count for free.
	 *
	 * @param {import('./state.js').State} state
	 * @returns {import('./integrators.js').AccelerationFn}
	 */
	#measuredAccelerationFn(state) {
		const accel = this.#accelerationFn(state);
		const { n, r } = state;
		const revision = this.revision;
		return (x, y, ax, ay) => {
			accel(x, y, ax, ay);
			let worst = this.#stiffness;
			for (let i = 0; i < n; i++) {
				const ratio = (ax[i] * ax[i] + ay[i] * ay[i]) / (r[i] * r[i]);
				if (ratio > worst) worst = ratio;
			}
			this.#stiffness = worst;
			this.#stiffnessRevision = revision;
		};
	}

	/**
	 * Conserved quantities, useful for judging integrator accuracy.
	 *
	 * @param {{ potential?: boolean }} [options] Potential energy is O(n²); skip it for huge n.
	 * @returns {Diagnostics}
	 */
	diagnostics({ potential = true } = {}) {
		let mass = 0;
		let kinetic = 0;
		let px = 0;
		let py = 0;
		let angular = 0;
		let cx = 0;
		let cy = 0;
		for (const b of this.bodies) {
			mass += b.m;
			kinetic += 0.5 * b.m * (b.vx * b.vx + b.vy * b.vy);
			px += b.m * b.vx;
			py += b.m * b.vy;
			angular += b.m * (b.x * b.vy - b.y * b.vx);
			cx += b.m * b.x;
			cy += b.m * b.y;
		}
		const pe = potential
			? potentialEnergy((this.#state = loadState(this.bodies, this.#state)), this.#config.G)
			: Number.NaN;
		return {
			bodies: this.bodies.length,
			mass,
			kinetic,
			potential: pe,
			total: kinetic + pe,
			momentum: { x: px, y: py },
			angularMomentum: angular,
			centerOfMass: mass > 0 ? { x: cx / mass, y: cy / mass } : { x: 0, y: 0 },
		};
	}

	/** @returns {Body | undefined} */
	heaviestBody() {
		let best;
		for (const b of this.bodies) if (!best || b.m > best.m) best = b;
		return best;
	}

	/**
	 * A packed copy of the current bodies, e.g. for trajectory prediction.
	 *
	 * @param {import('./state.js').State} [reuse]
	 */
	snapshot(reuse) {
		return loadState(this.bodies, reuse);
	}
}

/**
 * @param {import('./state.js').State} state
 * @param {number} gamma
 * @param {number} dt
 */
function applyDrag(state, gamma, dt) {
	if (gamma === 0) return;
	const k = Math.exp(-gamma * dt);
	for (let i = 0; i < state.n; i++) {
		state.vx[i] *= k;
		state.vy[i] *= k;
	}
}
