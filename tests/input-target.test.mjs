// Input goes where the window shows what was touched. Run with `node tests/input-target.test.mjs`.
//
// The screen (`globalThis.canvas`) is what Migo presents. A page that keeps canvases of its own in its document has them
// composited onto the screen (display.js), and a browser sends an event to the element under the point -- so a touch on
// such a page's canvas must reach that canvas, not the screen. Godot listens on its own <canvas id="canvas"> and nowhere
// else, and with every event sent to the screen its Start button never heard a tap.
//
// Contract:
//  - With no canvas in the document, events go to the screen, as before.
//  - With a composited canvas, a touch inside its box reaches it: touchstart (and the Touch objects' target), the touch
//    pointer's pointerdown, and the compatibility mousedown / click of a click, each with the canvas as `target`.
//  - A touch outside every composited canvas goes to <body>, and the canvas hears nothing.
//  - A touch keeps the element it began on: its touchmove and touchend go there even once it has moved outside.

import assert from "node:assert/strict";

let touchStart, touchMove, touchEnd, mouseDown, mouseUp;
// The runtime's canvases are event targets of their own; so are these.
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
  getSystemInfoSync: () => ({ platform: "android", system: "x", language: "en", version: "1", screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  onWindowResize: () => {},
  createImage: () => ({}), createCanvas: fakeCanvas,
  createInnerAudioContext: () => ({ onCanplay(){}, onPlay(){}, onPause(){}, onEnded(){}, onError(){}, play(){}, pause(){}, seek(){} }),
  getStorageInfoSync: () => ({ keys: [] }), getStorageSync: () => "", setStorageSync: () => {}, removeStorageSync: () => {}, clearStorageSync: () => {},
  request: () => ({ abort() {} }), connectSocket: () => ({ onOpen(){}, onMessage(){}, onClose(){}, onError(){}, send(){}, close(){} }),
  onTouchStart: (cb) => { touchStart = cb; }, onTouchMove: (cb) => { touchMove = cb; },
  onTouchEnd: (cb) => { touchEnd = cb; }, onTouchCancel: () => {},
  onMouseDown: (cb) => { mouseDown = cb; }, onMouseMove: () => {},
  onMouseUp: (cb) => { mouseUp = cb; }, onWheel: () => {},
};

await import("../src/index.js");

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const touch = (x, y) => ({ identifier: 7, clientX: x, clientY: y });
const start = (x, y) => touchStart({ touches: [touch(x, y)], changedTouches: [touch(x, y)], timeStamp: 1 });
const move = (x, y) => touchMove({ touches: [touch(x, y)], changedTouches: [touch(x, y)], timeStamp: 2 });
const end = (x, y) => touchEnd({ touches: [], changedTouches: [touch(x, y)], timeStamp: 3 });
const click = async (x, y) => {
  start(x, y);
  mouseDown({ x, y, button: 0, timeStamp: 1 });
  await flush();
  end(x, y);
  mouseUp({ x, y, button: 0, timeStamp: 3 });
  await flush();
};

function listen(target, types) {
  const heard = [];
  const listeners = types.map((type) => {
    const listener = (ev) => heard.push(`${type}@${ev.target === target ? "it" : ev.target === document.body ? "body" : ev.target === globalThis.canvas ? "screen" : "other"}`);
    target.addEventListener(type, listener);
    return [type, listener];
  });
  return { heard, stop: () => listeners.forEach(([type, listener]) => target.removeEventListener(type, listener)) };
}

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log("ok -", name);
  } catch (error) {
    failures++;
    console.error("FAIL -", name, "\n   ", error.message);
  }
}

await check("with no canvas in the document, a touch goes to the screen", async () => {
  const onScreen = listen(globalThis.canvas, ["touchstart"]);
  let touchTarget = null;
  const onDocument = (ev) => { touchTarget = ev.changedTouches[0].target; };
  document.addEventListener("touchstart", onDocument);
  start(10, 10);
  end(10, 10);
  await flush();
  document.removeEventListener("touchstart", onDocument);
  onScreen.stop();
  assert.deepEqual(onScreen.heard, ["touchstart@it"]);
  assert.equal(touchTarget, globalThis.canvas);
});

// A page canvas the screen composites: 200 x 200 at (100, 300) in the window.
document._mainCanvasRouted = true;
const page = document.createElement("canvas");
assert.notEqual(page, globalThis.canvas, "the test's canvas is the page's own, not the screen");
page.width = 200;
page.height = 200;
page.style.position = "absolute";
page.style.left = "100px";
page.style.top = "300px";
document.body.appendChild(page);

await check("a touch inside the page's canvas reaches the canvas, its pointer and its click too", async () => {
  const onPage = listen(page, ["touchstart", "touchend", "pointerdown", "pointerup", "mousedown", "mouseup", "click"]);
  let touchTarget = null;
  const onDocument = (ev) => { touchTarget = ev.changedTouches[0].target; };
  document.addEventListener("touchstart", onDocument);
  await click(150, 350);
  document.removeEventListener("touchstart", onDocument);
  onPage.stop();
  for (const type of ["touchstart", "touchend", "pointerdown", "pointerup", "mousedown", "mouseup", "click"]) {
    assert.ok(onPage.heard.includes(`${type}@it`), `${type} reached the canvas: ${onPage.heard.join(", ")}`);
  }
  assert.equal(touchTarget, page, "the Touch's target is the canvas");
});

await check("a touch outside every composited canvas goes to <body>", async () => {
  const onPage = listen(page, ["touchstart", "pointerdown", "mousedown"]);
  const onBody = listen(document.body, ["touchstart"]);
  await click(50, 100);
  onPage.stop();
  onBody.stop();
  assert.deepEqual(onPage.heard, []);
  assert.deepEqual(onBody.heard, ["touchstart@it"]);
});

await check("a touch keeps the element it began on", async () => {
  const onPage = listen(page, ["touchstart", "touchmove", "touchend"]);
  start(150, 350);
  move(10, 10);
  end(10, 10);
  await flush();
  onPage.stop();
  assert.deepEqual(onPage.heard, ["touchstart@it", "touchmove@it", "touchend@it"]);
});

if (failures) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log("all input-target checks passed");
