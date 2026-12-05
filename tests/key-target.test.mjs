// Key events go where a browser sends them: the focused element, else <body>, bubbling to document and window.
// Run with `node tests/key-target.test.mjs`.
//
// Ebitengine and Godot focus their own canvas and listen for keys on it. Dispatched on document and window only, those
// listeners never heard a key (Ebitengine's 2048 moved no tile on the runtime).
//
// Contract:
//  - With nothing focused, keydown / keypress / keyup target <body> and reach body, document and window listeners.
//  - After canvas.focus(), they target the canvas, which hears them, and bubble on to document and window.
//  - Element.focus() makes an element the target too; blur() hands focus back to <body>.

import assert from "node:assert/strict";

let keyDown, keyUp;
function fakeCanvas() {
  const listeners = new Map();
  return {
    width: 0, height: 0, style: {}, getContext: () => ({}),
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    removeEventListener(type, fn) { const list = listeners.get(type) || []; const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); },
    dispatchEvent(ev) { for (const fn of [...(listeners.get(ev.type) || [])]) fn.call(this, ev); return !ev.defaultPrevented; },
  };
}
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 400, windowHeight: 800, screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  getSystemInfoSync: () => ({ platform: "windows", system: "x", language: "en", version: "1", screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  onWindowResize: () => {},
  createImage: () => ({}), createCanvas: fakeCanvas,
  createInnerAudioContext: () => ({ onCanplay(){}, onPlay(){}, onPause(){}, onEnded(){}, onError(){}, play(){}, pause(){}, seek(){} }),
  getStorageInfoSync: () => ({ keys: [] }), getStorageSync: () => "", setStorageSync: () => {}, removeStorageSync: () => {}, clearStorageSync: () => {},
  request: () => ({ abort() {} }), connectSocket: () => ({ onOpen(){}, onMessage(){}, onClose(){}, onError(){}, send(){}, close(){} }),
  onKeyDown: (cb) => { keyDown = cb; }, onKeyUp: (cb) => { keyUp = cb; },
};

await import("../src/index.js");

const key = (over = {}) => ({ key: "a", code: "KeyA", timeStamp: 1, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false, ...over });
function hear(targets) {
  const heard = [];
  const stops = [];
  for (const [label, target] of targets) {
    for (const type of ["keydown", "keypress", "keyup"]) {
      const fn = (ev) => heard.push(`${type}@${label}:${ev.target === document.body ? "body" : ev.target === document ? "document" : ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : "canvas"}`);
      target.addEventListener(type, fn);
      stops.push(() => target.removeEventListener(type, fn));
    }
  }
  return { heard, stop: () => stops.forEach((s) => s()) };
}

let failures = 0;
function check(name, fn) {
  try { fn(); console.log("ok -", name); } catch (e) { failures++; console.error("FAIL -", name, "\n   ", e.message); }
}

const page = document.createElement("canvas");
document.body.appendChild(page);
const div = document.createElement("div");
document.body.appendChild(div);

check("with nothing focused, keys target <body> and reach body, document and window", () => {
  const r = hear([["body", document.body], ["document", document], ["window", globalThis]]);
  keyDown(key());
  keyUp(key());
  r.stop();
  assert.deepEqual(r.heard, [
    "keydown@body:body", "keydown@document:body", "keydown@window:body",
    "keypress@body:body", "keypress@document:body", "keypress@window:body",
    "keyup@body:body", "keyup@document:body", "keyup@window:body",
  ]);
});

check("a focused canvas hears its keys, and they bubble on to document and window", () => {
  page.focus();
  assert.equal(document.activeElement, page);
  const r = hear([["canvas", page], ["document", document], ["window", globalThis]]);
  keyDown(key({ key: "ArrowLeft", code: "ArrowLeft" }));
  keyUp(key({ key: "ArrowLeft", code: "ArrowLeft" }));
  r.stop();
  assert.deepEqual(r.heard, [
    "keydown@canvas:canvas", "keydown@document:canvas", "keydown@window:canvas",
    "keyup@canvas:canvas", "keyup@document:canvas", "keyup@window:canvas",
  ]);
  page.blur();
  assert.equal(document.activeElement, document.body, "blur hands focus back to <body>");
});

check("Element.focus() makes an element the target; blur() hands it back", () => {
  div.focus();
  assert.equal(document.activeElement, div);
  const r = hear([["div", div], ["document", document]]);
  keyDown(key({ key: "Escape", code: "Escape" }));
  r.stop();
  assert.deepEqual(r.heard, ["keydown@div:div", "keydown@document:div"]);
  div.blur();
  assert.equal(document.activeElement, document.body);
});

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("all key-target checks passed");
