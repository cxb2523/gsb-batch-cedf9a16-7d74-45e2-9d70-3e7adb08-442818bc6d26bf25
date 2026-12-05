// MessageChannel, CustomEvent, ErrorEvent and OffscreenCanvas. Run with `node tests/message-channel-offscreen.test.mjs`.
//
// Contract:
//  - A MessageChannel's ports post to each other: a structured clone, delivered as a task of its own per message once
//    the receiving port is started (start() or setting onmessage); messages wait until then; a closed port sends and
//    receives nothing; what cannot be cloned is the poster's DataCloneError; `new MessagePort()` is illegal.
//  - CustomEvent carries `detail` through dispatchEvent; ErrorEvent its message, location and error.
//  - `new OffscreenCanvas(w, h)` is a host canvas (what migo.createCanvas makes) of that size, `instanceof
//    OffscreenCanvas`, with convertToBlob; fewer than two arguments is a TypeError.

import assert from "node:assert/strict";

const canvases = [];
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 400, windowHeight: 800, screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  getSystemInfoSync: () => ({ platform: "android", system: "x", language: "en", version: "1", screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => {
    const canvas = { width: 300, height: 150, getContext() { return { canvas }; }, toDataURL: () => "data:image/png;base64,iVBORw0K" };
    canvases.push(canvas);
    return canvas;
  },
  createInnerAudioContext: () => ({ onCanplay(){}, onPlay(){}, onPause(){}, onEnded(){}, onError(){}, play(){}, pause(){}, seek(){} }),
  getStorageInfoSync: () => ({ keys: [] }), getStorageSync: () => "", setStorageSync: () => {}, removeStorageSync: () => {}, clearStorageSync: () => {},
  request: () => ({ abort() {} }), connectSocket: () => ({ onOpen(){}, onMessage(){}, onClose(){}, onError(){}, send(){}, close(){} }),
  getFileSystemManager: () => ({ readFileSync: () => "" }),
};

await import("../src/index.js");
// The adapter's own: Node has its own MessageChannel, CustomEvent, Event and EventTarget, which the adapter leaves in
// place (it installs only what a global scope lacks, as the runtime's does).
const { MessageChannel, MessagePort, MessageEvent } = await import("../src/message-channel.js");
const { CustomEvent, ErrorEvent, Event } = await import("../src/events.js");
const { default: EventTarget } = await import("../src/event-target.js");
const { OffscreenCanvas } = await import("../src/offscreen-canvas.js");

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log("ok -", name); } catch (e) { failures++; console.error("FAIL -", name, "\n   ", e.message); }
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
// Wait for an observable condition instead of a fixed drain: on slow or
// timer-coarsened machines the per-message chained tasks can land later than a
// short fixed sleep, while the order contract itself is unchanged.
const waitFor = async (predicate, timeout = 4000) => {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("waitFor condition not reached within " + timeout + "ms");
    await tick();
  }
};

await check("a channel's ports post clones to each other, one task per message, once started", async () => {
  const { port1, port2 } = new MessageChannel();
  const heard = [];
  const sent = { n: 1, list: [1, 2] };
  port1.postMessage(sent);
  port1.postMessage("second");
  await tick();
  assert.deepEqual(heard, [], "nothing before port2 is started");
  port2.onmessage = (event) => {
    heard.push(event.data);
    queueMicrotask(() => heard.push("microtask"));
  };
  await waitFor(() => heard.length >= 4);
  assert.deepEqual(heard[0], { n: 1, list: [1, 2] });
  assert.notEqual(heard[0], sent, "a clone, not the object");
  assert.deepEqual(heard.slice(1), ["microtask", "second", "microtask"], "a task of its own per message");
  let listened = null;
  port1.addEventListener("message", (event) => { listened = event; });
  port1.start();
  port2.postMessage(7);
  await waitFor(() => listened !== null);
  assert.ok(listened instanceof MessageEvent && listened.data === 7 && listened.target === port1);
});

await check("a closed port sends and receives nothing; an uncloneable message is the poster's error", async () => {
  const { port1, port2 } = new MessageChannel();
  const heard = [];
  port2.onmessage = (event) => heard.push(event.data);
  port2.close();
  port1.postMessage("lost");
  await tick();
  assert.deepEqual(heard, []);
  assert.throws(() => port1.postMessage(() => {}), (e) => e.name === "DataCloneError");
  assert.throws(() => new MessagePort(), TypeError);
});

await check("CustomEvent carries its detail, ErrorEvent its error", () => {
  const target = new EventTarget();
  let got = null;
  target.addEventListener("ping", (event) => { got = event.detail; });
  target.dispatchEvent(new CustomEvent("ping", { detail: { level: 3 } }));
  assert.deepEqual(got, { level: 3 });
  assert.equal(new CustomEvent("x").detail, null);
  const error = new Error("boom");
  const event = new ErrorEvent("error", { message: "boom", filename: "game.js", lineno: 4, colno: 2, error });
  assert.ok(event instanceof Event);
  assert.deepEqual([event.message, event.filename, event.lineno, event.colno, event.error], ["boom", "game.js", 4, 2, error]);
});

await check("new OffscreenCanvas(w, h) is a host canvas of that size, with convertToBlob", async () => {
  const before = canvases.length;
  const offscreen = new OffscreenCanvas(64, 32);
  assert.equal(canvases.length, before + 1);
  assert.equal(offscreen, canvases[canvases.length - 1], "the runtime's canvas itself, a drawImage source");
  assert.equal(offscreen.width, 64);
  assert.equal(offscreen.height, 32);
  assert.ok(offscreen instanceof OffscreenCanvas);
  assert.ok(!(canvases[0] instanceof OffscreenCanvas), "the screen is not one");
  assert.equal(Object.prototype.toString.call(offscreen), "[object OffscreenCanvas]");
  assert.equal(offscreen.getContext("2d").canvas, offscreen);
  const blob = await offscreen.convertToBlob();
  assert.equal(blob.type, "image/png");
  assert.ok(blob.size > 0);
  assert.ok(!("transferToImageBitmap" in offscreen));
  assert.throws(() => new OffscreenCanvas(1), TypeError);
});

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("all message-channel/offscreen checks passed");
