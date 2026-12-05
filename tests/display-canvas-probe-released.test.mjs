// A feature probe handed the screen lets it go when it loses its context: PixiJS 8 checks for WebGL with a canvas of
// its own (sized, a context, then WEBGL_lose_context's loseContext()) each time it sets up a renderer, and set up once
// the page has loaded, its probe was handed the screen -- whose lost WebGL 1 context then refused the renderer's WebGL 2
// one.

import assert from "node:assert/strict";

const made = [];
const contextOf = (canvas, kind) => {
  const extension = { lost: false, loseContext() { this.lost = true; }, restoreContext() {} };
  return { kind, canvas, getExtension: (name) => (name === "WEBGL_lose_context" ? extension : null), extension };
};
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => {
    const canvas = {
      n: made.length, width: 0, height: 0, toDataURL: () => "data:,",
      getContext(kind) {
        if (this._context) return this._contextKind === kind ? this._context : null;
        this._context = contextOf(this, kind);
        this._contextKind = kind;
        return this._context;
      },
      // The runtime's: a context lost through the extension is let go.
      _releaseLostContext() {
        if (!this._context || !this._context.extension.lost) return false;
        this._context = null;
        this._contextKind = undefined;
        return true;
      },
    };
    made.push(canvas);
    return canvas;
  },
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
};

await import("../src/index.js");
const { document } = globalThis;
const onscreen = globalThis.canvas;
await new Promise((resolve) => setTimeout(resolve, 20));
assert.equal(document.readyState, "complete");

// The probe: handed the screen, sized by Pixi's DOM adapter, a WebGL 1 context with a stencil, lost at once.
const probe = document.createElement("canvas");
assert.equal(probe, onscreen, "the first canvas made once the document is ready is handed the screen");
const handedWidth = onscreen.width;
probe.width = 0;
probe._sizedByContent = true; // what the runtime records
const gl = probe.getContext("webgl");
assert.ok(gl);
const lose = gl.getExtension("WEBGL_lose_context");
assert.equal(gl.getExtension("WEBGL_lose_context"), lose, "the extension is one object");
lose.loseContext();
assert.equal(onscreen._context, null, "the lost probe context is let go");
assert.equal(onscreen.width, handedWidth, "the screen has the size it was handed with again");
assert.ok(!onscreen._sizedByContent, "and is not the page's sized canvas");

// The page's next canvases are not handed the screen: a probe's library makes more (PixiJS 8 a WebGL test context
// it keeps), and the page's display canvas is shown by the composite.
const later = document.createElement("canvas");
assert.notEqual(later, onscreen, "a canvas made after a probe is offscreen");
later.getContext("webgl");
assert.equal(onscreen._context, null, "and the screen stays free");

// A page that draws on the screen by name takes the context it asks for.
onscreen.width = 390;
onscreen._sizedByContent = true; // what the runtime records when the page sizes its screen
const gl2 = onscreen.getContext("webgl2");
assert.ok(gl2 && gl2.kind === "webgl2", "the screen gives the renderer its WebGL 2 context");

// Its context, lost later, is the page's to restore.
await new Promise((resolve) => setTimeout(resolve, 0));
gl2.getExtension("WEBGL_lose_context").loseContext();
assert.equal(onscreen._context, gl2, "a display context lost later stays");

console.log("display-canvas-probe-released tests: all passed");
