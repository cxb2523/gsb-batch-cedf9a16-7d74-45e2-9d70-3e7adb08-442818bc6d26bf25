// The fields and methods a browser's key and mouse events have, which engines read unguarded.
// Run with `node tests/event-fields.test.mjs`.
//
// Contract:
//  - MouseEvent, PointerEvent, WheelEvent and KeyboardEvent answer getModifierState(): the four modifiers from their flags,
//    the lock keys from the init, false otherwise. Ebitengine calls it on every mousedown and keydown; without it the Go
//    program panicked ("getModifierState is not a function") and exited on the first click -- every Ebitengine game.
//  - A keydown / keyup carries the legacy keyCode, which and location a browser gives it (US layout), charCode 0.
//  - A keydown that produces a character and was not cancelled is followed by a keypress whose charCode, keyCode and
//    which are the character's; none for a cancelled keydown, a Ctrl or Meta chord, or a key with no character.
//  - mousedown / mouseup / click have detail 1 (the click count) and view = the window.

import assert from "node:assert/strict";

let keyDown, keyUp, touchStart, touchEnd, mouseDown, mouseUp;
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 400, windowHeight: 800, screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  getSystemInfoSync: () => ({ platform: "android", system: "x", language: "en", version: "1", screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  onWindowResize: () => {},
  createImage: () => ({}), createCanvas: () => ({ getContext: () => ({}) }),
  createInnerAudioContext: () => ({ onCanplay(){}, onPlay(){}, onPause(){}, onEnded(){}, onError(){}, play(){}, pause(){}, seek(){} }),
  getStorageInfoSync: () => ({ keys: [] }), getStorageSync: () => "", setStorageSync: () => {}, removeStorageSync: () => {}, clearStorageSync: () => {},
  request: () => ({ abort() {} }), connectSocket: () => ({ onOpen(){}, onMessage(){}, onClose(){}, onError(){}, send(){}, close(){} }),
  onKeyDown: (cb) => { keyDown = cb; }, onKeyUp: (cb) => { keyUp = cb; },
  onTouchStart: (cb) => { touchStart = cb; }, onTouchMove: () => {}, onTouchEnd: (cb) => { touchEnd = cb; }, onTouchCancel: () => {},
  onMouseDown: (cb) => { mouseDown = cb; }, onMouseMove: () => {}, onMouseUp: (cb) => { mouseUp = cb; }, onWheel: () => {},
};

await import("../src/index.js");

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log("ok -", name); }
  catch (e) { failures++; console.error("FAIL -", name, "\n   ", e.message); }
}
function record(types) {
  const seen = [];
  const listeners = types.map((type) => { const fn = (e) => seen.push(e); document.addEventListener(type, fn); return [type, fn]; });
  return { seen, stop: () => listeners.forEach(([t, f]) => document.removeEventListener(t, f)) };
}
const key = (over = {}) => ({ key: "a", code: "KeyA", timeStamp: 1, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false, ...over });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

await check("the event classes answer getModifierState", () => {
  for (const Class of [MouseEvent, PointerEvent, WheelEvent, KeyboardEvent]) {
    const ev = new Class("x", { shiftKey: true, ctrlKey: false, modifierCapsLock: true });
    assert.equal(typeof ev.getModifierState, "function", `${Class.name}.getModifierState`);
    assert.equal(ev.getModifierState("Shift"), true, `${Class.name} Shift`);
    assert.equal(ev.getModifierState("Control"), false, `${Class.name} Control`);
    assert.equal(ev.getModifierState("CapsLock"), true, `${Class.name} CapsLock`);
    assert.equal(ev.getModifierState("NumLock"), false, `${Class.name} NumLock`);
    assert.equal(ev.getModifierState("Banana"), false, `${Class.name} unknown key`);
  }
  assert.equal(new TouchEvent("touchstart").shiftKey, false, "TouchEvent has the flags");
});

await check("the runtime's mouse and touch reach content as events with getModifierState", async () => {
  const r = record(["mousedown", "mouseup", "click", "pointerdown"]);
  touchStart({ touches: [{ identifier: 1, clientX: 5, clientY: 5 }], changedTouches: [{ identifier: 1, clientX: 5, clientY: 5 }], timeStamp: 1 });
  mouseDown({ x: 5, y: 5, button: 0, timeStamp: 1 });
  await flush();
  touchEnd({ touches: [], changedTouches: [{ identifier: 1, clientX: 5, clientY: 5 }], timeStamp: 2 });
  mouseUp({ x: 5, y: 5, button: 0, timeStamp: 2 });
  await flush();
  r.stop();
  assert.ok(r.seen.length >= 3, `events dispatched: ${r.seen.map((e) => e.type).join(", ")}`);
  for (const ev of r.seen) {
    assert.equal(ev.getModifierState("CapsLock"), false, `${ev.type}.getModifierState`);
    if (ev.type !== "pointerdown") assert.equal(ev.detail, 1, `${ev.type}.detail`);
    assert.equal(ev.view, globalThis.window, `${ev.type}.view`);
  }
});

await check("keydown and keyup carry keyCode, which and location", () => {
  const r = record(["keydown", "keyup"]);
  const cases = [
    [{ key: "a", code: "KeyA" }, 65, 0], [{ key: "A", code: "KeyA", shiftKey: true }, 65, 0],
    [{ key: "!", code: "Digit1", shiftKey: true }, 49, 0], [{ key: " ", code: "Space" }, 32, 0],
    [{ key: "ArrowLeft", code: "ArrowLeft" }, 37, 0], [{ key: "Enter", code: "Enter" }, 13, 0],
    [{ key: "Escape", code: "Escape" }, 27, 0], [{ key: "F5", code: "F5" }, 116, 0],
    [{ key: "Shift", code: "ShiftLeft" }, 16, 1], [{ key: "Control", code: "ControlRight" }, 17, 2],
    [{ key: "7", code: "Numpad7" }, 103, 3], [{ key: ";", code: "Semicolon" }, 186, 0],
    [{ key: "Unidentified", code: "" }, 0, 0], [{ key: "q", code: "" }, 81, 0],
  ];
  for (const [over, code, location] of cases) {
    keyDown(key(over));
    keyUp(key(over));
  }
  r.stop();
  cases.forEach(([over, code, location], i) => {
    for (const ev of [r.seen[2 * i], r.seen[2 * i + 1]]) {
      assert.equal(ev.keyCode, code, `${ev.type} ${over.code || over.key} keyCode`);
      assert.equal(ev.which, code, `${ev.type} ${over.code || over.key} which`);
      assert.equal(ev.location, location, `${ev.type} ${over.code || over.key} location`);
      assert.equal(ev.charCode, 0, `${ev.type} charCode`);
    }
  });
  assert.equal(KeyboardEvent.DOM_KEY_LOCATION_NUMPAD, 3);
});

await check("a character keydown is followed by a keypress with the character's code", () => {
  const r = record(["keydown", "keypress"]);
  keyDown(key({ key: "A", code: "KeyA", shiftKey: true }));
  keyDown(key({ key: "Enter", code: "Enter" }));
  keyDown(key({ key: "é", code: "KeyE" }));
  r.stop();
  assert.deepEqual(r.seen.map((e) => e.type), ["keydown", "keypress", "keydown", "keypress", "keydown", "keypress"]);
  const [a, enter, e] = [r.seen[1], r.seen[3], r.seen[5]];
  assert.deepEqual([a.charCode, a.keyCode, a.which, a.key, a.shiftKey], [65, 65, 65, "A", true]);
  assert.deepEqual([enter.charCode, enter.keyCode], [13, 13]);
  assert.equal(e.charCode, 0xe9);
});

await check("no keypress for a cancelled keydown, a Ctrl or Meta chord, or a key with no character", () => {
  const r = record(["keypress"]);
  const cancel = (ev) => ev.preventDefault();
  document.addEventListener("keydown", cancel);
  keyDown(key({ key: "b", code: "KeyB" }));
  document.removeEventListener("keydown", cancel);
  keyDown(key({ key: "c", code: "KeyC", ctrlKey: true }));
  keyDown(key({ key: "v", code: "KeyV", metaKey: true }));
  keyDown(key({ key: "ArrowUp", code: "ArrowUp" }));
  keyDown(key({ key: "Shift", code: "ShiftLeft" }));
  keyUp(key({ key: "d", code: "KeyD" }));
  r.stop();
  assert.deepEqual(r.seen.map((e) => e.key), []);
});

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("all event-fields checks passed");
