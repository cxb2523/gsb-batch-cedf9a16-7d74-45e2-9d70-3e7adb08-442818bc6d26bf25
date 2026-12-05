// A page that runs its loop on setInterval and never asks for a frame (jakesgordon's Breakout and Pong): a timer's
// callback is a task, and the HTML event loop gives the page a rendering update after it -- so the document canvas it
// draws into is composited onto the screen. A page with nothing to composite asks for no frame.

import assert from "node:assert/strict";

const made = [];
const frames = [];
const draws = [];
let hostIds = 0;

function hostCanvas() {
  const canvas = {
    n: made.length, width: 0, height: 0, style: {},
    getContext(kind) {
      if (this._context) return this._contextKind === kind ? this._context : null;
      this._contextKind = kind;
      this._context = kind === "2d" ? {
        canvas: this, globalAlpha: 1, setTransform() {}, clearRect() {}, fillRect() {},
        drawImage(source) { draws.push(source.n); },
      } : { kind };
      return this._context;
    },
    toDataURL: () => "data:,",
  };
  made.push(canvas);
  return canvas;
}

globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: hostCanvas,
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
};
globalThis.requestAnimationFrame = (callback) => { frames.push(callback); return ++hostIds; };
globalThis.cancelAnimationFrame = () => {};
const runHostFrame = (time) => { const due = frames.splice(0); for (const callback of due) callback(time); return due.length; };
const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await import("../src/index.js");
const { document } = globalThis;
const screen = globalThis.canvas;
screen.width = 1170; screen.height = 2532;

// The page's canvas, made as a page's body makes it -- before DOMContentLoaded, so it is not handed the screen.
const page = document.createElement("canvas");
page.width = 640; page.height = 480;
page.style.width = "320px"; page.style.height = "240px";
assert.notEqual(page, screen);

// Not yet in the document: a timer asks for no frame.
frames.length = 0;
await tick(5);
assert.equal(frames.length, 0, "no document canvas: no frame after a timer");

// In the document, drawn from setInterval only.
document.body.appendChild(page);
await tick(300);                                     // past the recheck interval
let drawn = 0;
const loop = setInterval(() => { drawn++; }, 10);
await tick(40);
clearInterval(loop);
assert.ok(drawn >= 2, `the interval ran (${drawn})`);
assert.equal(frames.length, 1, "one frame asked for, however many timer tasks ran before it");
runHostFrame(16);
assert.deepEqual(draws, [page.n], "and that frame composites the page's canvas");

// setTimeout too, with its arguments.
draws.length = 0;
const got = await new Promise((resolve) => setTimeout((a, b) => resolve([a, b]), 1, "x", 2));
assert.deepEqual(got, ["x", 2]);
assert.equal(frames.length, 1);
runHostFrame(32);
assert.deepEqual(draws, [page.n]);

// Once the screen is one of the document's canvases nothing is composited: the next frame learns it, and timers ask
// for no frame after that.
document.body.removeChild(page);
document.body.appendChild(screen);
await tick(5);
runHostFrame(48);
frames.length = 0;
await tick(5);
assert.equal(frames.length, 0, "the screen is in the document: no frame after a timer");

console.log("display-timer-composite: ok");
