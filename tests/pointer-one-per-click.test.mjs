// One click is one pointer. Run with `node tests/pointer-one-per-click.test.mjs`.
//
// A desktop host reports a click as the mouse and as one finger, each a host command of its own. Each stream used to
// make its own pointer events, so Pixi and Babylon -- which listen to pointer events only -- counted two pointerdowns
// for every click (6 for 3 taps on the Linux player).
//
// Contract:
//  - Mouse first, then its finger (the desktop hosts' order): one pointerdown and one pointerup, pointerType "mouse";
//    the drag between them moves that pointer only.
//  - Finger first, then the mouse: one of each, pointerType "touch".
//  - A finger alone, or a mouse alone, still makes its pointer events.

import assert from "node:assert/strict";

let touchStart, touchMove, touchEnd, mouseDown, mouseMove, mouseUp;
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 400, windowHeight: 800, screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  getSystemInfoSync: () => ({ platform: "windows", system: "x", language: "en", version: "1", screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  onWindowResize: () => {},
  createImage: () => ({}), createCanvas: () => ({ getContext: () => ({}) }),
  createInnerAudioContext: () => ({ onCanplay(){}, onPlay(){}, onPause(){}, onEnded(){}, onError(){}, play(){}, pause(){}, seek(){} }),
  getStorageInfoSync: () => ({ keys: [] }), getStorageSync: () => "", setStorageSync: () => {}, removeStorageSync: () => {}, clearStorageSync: () => {},
  request: () => ({ abort() {} }), connectSocket: () => ({ onOpen(){}, onMessage(){}, onClose(){}, onError(){}, send(){}, close(){} }),
  onTouchStart: (cb) => { touchStart = cb; }, onTouchMove: (cb) => { touchMove = cb; }, onTouchEnd: (cb) => { touchEnd = cb; }, onTouchCancel: () => {},
  onMouseDown: (cb) => { mouseDown = cb; }, onMouseMove: (cb) => { mouseMove = cb; }, onMouseUp: (cb) => { mouseUp = cb; }, onWheel: () => {},
};

await import("../src/index.js");

const turn = () => new Promise((r) => setTimeout(r, 1));
const t = (x, y, id = 0) => ({ identifier: id, clientX: x, clientY: y });
const touch = {
  start: (x, y) => touchStart({ touches: [t(x, y)], changedTouches: [t(x, y)], timeStamp: 1 }),
  move: (x, y) => touchMove({ touches: [t(x, y)], changedTouches: [t(x, y)], timeStamp: 2 }),
  end: (x, y) => touchEnd({ touches: [], changedTouches: [t(x, y)], timeStamp: 3 }),
};
const mouse = {
  down: (x, y) => mouseDown({ x, y, button: 0, timeStamp: 1 }),
  move: (x, y) => mouseMove({ x, y, button: 0, movementX: 0, movementY: 0, timeStamp: 2 }),
  up: (x, y) => mouseUp({ x, y, button: 0, timeStamp: 3 }),
};
function record() {
  const seen = [];
  const listeners = ["pointerdown", "pointermove", "pointerup"].map((type) => {
    const fn = (e) => seen.push(`${type}:${e.pointerType}`);
    document.addEventListener(type, fn);
    return [type, fn];
  });
  return { seen, stop: () => listeners.forEach(([type, fn]) => document.removeEventListener(type, fn)) };
}
async function steps(list) { for (const step of list) { step(); await turn(); } await new Promise((r) => setTimeout(r, 5)); }

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log("ok -", name); } catch (e) { failures++; console.error("FAIL -", name, "\n   ", e.message); }
}

await check("mouse first: one pointer, a mouse, and the drag moves only it", async () => {
  const r = record();
  await steps([() => mouse.down(10, 10), () => touch.start(10, 10), () => mouse.move(20, 10), () => touch.move(20, 10),
    () => mouse.up(20, 10), () => touch.end(20, 10)]);
  r.stop();
  assert.deepEqual(r.seen, ["pointerdown:mouse", "pointermove:mouse", "pointerup:mouse"]);
});

await check("finger first: one pointer, a touch", async () => {
  const r = record();
  await steps([() => touch.start(30, 30), () => mouse.down(30, 30), () => touch.move(40, 30), () => mouse.move(40, 30),
    () => touch.end(40, 30), () => mouse.up(40, 30)]);
  r.stop();
  assert.deepEqual(r.seen.filter((s) => !s.startsWith("pointermove:mouse")), ["pointerdown:touch", "pointermove:touch", "pointerup:touch"],
    `no mouse pointer for the press: ${r.seen.join(", ")}`);
  assert.ok(!r.seen.includes("pointerdown:mouse") && !r.seen.includes("pointerup:mouse"), r.seen.join(", "));
});

await check("a finger alone makes its pointer", async () => {
  const r = record();
  await steps([() => touch.start(50, 50), () => touch.end(50, 50)]);
  r.stop();
  assert.deepEqual(r.seen, ["pointerdown:touch", "pointerup:touch"]);
});

await check("a mouse alone makes its pointer", async () => {
  const r = record();
  await steps([() => mouse.down(60, 60), () => mouse.up(60, 60)]);
  r.stop();
  assert.deepEqual(r.seen, ["pointerdown:mouse", "pointerup:mouse"]);
});

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("all pointer-one-per-click checks passed");
