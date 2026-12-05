/**
 * Headless test harness for q5play.
 *
 * q5play is normally loaded by a q5.js instance in a browser. In Node there
 * is no DOM/WebGPU, so we:
 *  1. install the minimal browser globals q5.js reaches for while loading
 *  2. import q5.js (it registers a global Q5 constructor)
 *  3. import the local q5play.js addon
 *  4. create a non-rendering Q5 instance and manually run q5play's presetup
 *     hook, which loads the Box2D v3 WASM build and creates the physics world
 *
 * Physics is stepped manually with `q.world.physicsUpdate()` (autoStep off),
 * making every test fully deterministic.
 */

globalThis.window ??= {
	matchMedia: () => ({ matches: false }),
	addEventListener() {},
	removeEventListener() {},
	innerWidth: 1024,
	innerHeight: 768,
	screen: { orientation: {} }
};
globalThis.matchMedia ??= globalThis.window.matchMedia;

await import('q5/q5.js');
await import(new URL('../../q5play.js', import.meta.url).href);

export async function createQ5Play() {
	const q = new globalThis.Q5('graphics');
	q.noLoop();

	for (const hook of globalThis.Q5._addonHooks.presetup) {
		await hook.call(q, q._q);
	}

	// tests drive the physics clock themselves
	q.world.autoStep = false;

	return q;
}

// step the world n times, mirroring what q5playUpdate does each frame
export function step(q, n = 1) {
	for (let i = 0; i < n; i++) q.world.physicsUpdate();
}
