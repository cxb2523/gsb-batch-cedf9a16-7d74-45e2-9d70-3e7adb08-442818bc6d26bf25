// Where the composite lays a canvas out: one CSS dimension keeps the canvas's shape, as a replaced element's auto size
// does, and a transform's translations move the box -- a percentage of its own size, the `left: 50%; top: 50%;
// transform: translate(-50%, -50%)` that LittleJS (and many pages) centre a canvas with, which drew it from the
// screen's centre to the right and down.

import assert from "node:assert/strict";
import { boxOf } from "../src/layout.js";

const canvas = (width, height, style) => ({ width, height, style, getContext() {} });

// LittleJS's layers, on a 390 x 844 window.
assert.deepEqual(
  boxOf(canvas(720, 1280, { position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)", height: "100%" }), 390, 844),
  { left: 195 - 844 * 720 / 1280 / 2, top: 0, width: 844 * 720 / 1280, height: 844 },
  "centred, as tall as the window and as wide as its shape makes it");

// One dimension keeps the shape; both, or neither, are what they say.
assert.deepEqual(boxOf(canvas(200, 100, { width: "300px" }), 390, 844), { left: 0, top: 0, width: 300, height: 150 });
assert.deepEqual(boxOf(canvas(200, 100, { width: "300px", height: "50px" }), 390, 844), { left: 0, top: 0, width: 300, height: 50 });
assert.deepEqual(boxOf(canvas(200, 100, {}), 390, 844), { left: 0, top: 0, width: 200, height: 100 });

// translateX / translateY, pixels, and the rest of a transform ignored.
assert.deepEqual(boxOf(canvas(100, 100, { left: "10px", transform: "translateX(5px) scale(2) translateY(-20%)" }), 390, 844),
  { left: 15, top: -20, width: 100, height: 100 });
assert.deepEqual(boxOf(canvas(100, 100, { transform: "none" }), 390, 844), { left: 0, top: 0, width: 100, height: 100 });

console.log("layout-box tests: all passed");
