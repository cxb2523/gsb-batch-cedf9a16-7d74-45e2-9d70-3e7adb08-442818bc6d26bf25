// A canvas's layout members (getBoundingClientRect, clientWidth/Height, offsetWidth/Height) are its CSS box, not its
// drawing buffer (src/canvas.js): the screen without a style fills the window; a canvas with a style is laid out as the
// composite lays it out; any other is its intrinsic size. The runtime's answered the buffer: a Unity WebGL build,
// sizing its buffer each frame from its canvas's box times devicePixelRatio, grew it threefold a frame on a phone, and an
// engine mapping pointers through box / buffer (Pixi's autoDensity) put a tap at a third of where it landed.
import assert from "node:assert/strict";

globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => ({
    width: 390, height: 844, toDataURL: () => "data:,", getContext() { return {}; },
    // What the runtime's own canvas answers: its buffer.
    get clientWidth() { return this.width; },
    getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, width: this.width, height: this.height }; },
  }),
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
};

await import("../src/index.js");
const screen = globalThis.canvas;
assert.equal(globalThis.innerWidth, 390);

// The screen, unstyled: the window, whatever its buffer.
screen.width = 1170; screen.height = 2532;
let rect = screen.getBoundingClientRect();
assert.deepEqual([rect.left, rect.top, rect.width, rect.height], [0, 0, 390, 844]);
assert.equal(screen.clientWidth, 390);
assert.equal(screen.offsetHeight, 844);

// Unity's frame: the buffer from the box times the ratio. It settles at once.
for (let frame = 0; frame < 4; frame++) {
  const r = screen.getBoundingClientRect();
  screen.width = Math.round(r.width * 3);
  screen.height = Math.round(r.height * 3);
}
assert.deepEqual([screen.width, screen.height], [1170, 2532], "the buffer does not grow frame by frame");

// Pixi's autoDensity: a buffer of the CSS size times the resolution, the style the CSS size.
screen.style.width = "390px"; screen.style.height = "844px";
rect = screen.getBoundingClientRect();
assert.equal(screen.width / rect.width, 3, "a pointer maps through box / buffer = the resolution");

// Laid out as the composite lays it out: a percentage of the window, centred by a translation.
screen.style.width = "50%"; screen.style.height = ""; screen.style.left = "50%"; screen.style.transform = "translate(-50%, 0)";
rect = screen.getBoundingClientRect();
assert.equal(rect.width, 195);
assert.equal(rect.left, 97.5);

// Any other canvas, unstyled: its intrinsic size.
const { default: Canvas } = await import("../src/canvas.js");
const other = new Canvas();
other.width = 256; other.height = 128;
assert.deepEqual([other.clientWidth, other.clientHeight], [256, 128]);

console.log("canvas-css-box tests: all passed");
