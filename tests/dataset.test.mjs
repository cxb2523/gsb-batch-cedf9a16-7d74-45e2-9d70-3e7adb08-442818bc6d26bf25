// An element's dataset is its data-* attributes (HTML's DOMStringMap): camel case one way, kebab case the other, both
// directions, and what selectors see -- on the adapter's elements, images and the host's canvas.

import assert from "node:assert/strict";

globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => {
    // The engine's canvas keeps its other attributes as own properties (web/03_canvas.js).
    return {
      width: 0, height: 0, style: {}, getContext: () => ({}), toDataURL: () => "data:,",
      setAttribute(name, value) { this["_attr_" + String(name).toLowerCase()] = String(value); },
      getAttribute(name) { const v = this["_attr_" + String(name).toLowerCase()]; return v === undefined ? null : v; },
      removeAttribute(name) { delete this["_attr_" + String(name).toLowerCase()]; },
    };
  },
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
};
await import("../src/index.js");
const { default: DOMException } = await import("../src/dom-exception.js");
const { document } = globalThis;

// LittleJS's particle editor: a row named by its dataset, found by an attribute selector.
const box = document.createElement("div");
document.body.appendChild(box);
const row = document.createElement("div");
row.className = "row";
row.dataset.name = "speed";
box.appendChild(row);
assert.equal(row.getAttribute("data-name"), "speed", "a dataset write is the attribute");
assert.equal(document.querySelector(".row[data-name=speed]"), row, "and selectors see it");

// Camel case is the attribute's kebab case.
row.dataset.emitConeAngle = 3;
assert.equal(row.getAttribute("data-emit-cone-angle"), "3", "upper-case letters become -lower, values strings");
row.setAttribute("data-shape-row", "yes");
assert.equal(row.dataset.shapeRow, "yes", "an attribute is the dataset's");
assert.deepEqual(Object.keys(row.dataset), ["name", "emitConeAngle", "shapeRow"], "the names, in attribute order");
assert.deepEqual({ ...row.dataset }, { name: "speed", emitConeAngle: "3", shapeRow: "yes" });
assert.ok("shapeRow" in row.dataset);
assert.ok(!("missing" in row.dataset));
assert.equal(row.dataset.missing, undefined, "an absent one is undefined");

delete row.dataset.shapeRow;
assert.equal(row.getAttribute("data-shape-row"), null, "delete removes the attribute");
row.removeAttribute("data-name");
assert.equal(row.dataset.name, undefined, "removeAttribute takes it out of the dataset");
assert.equal(document.querySelector(".row[data-name=speed]"), null);

assert.throws(() => { row.dataset["bad-name"] = 1; }, (e) => e instanceof DOMException && e.name === "SyntaxError",
  "a name with a hyphen before a lower-case letter is DOM's SyntaxError");
assert.equal(Object.prototype.toString.call(row.dataset), "[object DOMStringMap]");
assert.equal(row.dataset, row.dataset, "one map per element");

// Markup: the parser's attributes are the dataset.
box.insertAdjacentHTML("beforeend", '<span id="tagged" data-tile-size="16"></span>');
assert.equal(document.getElementById("tagged").dataset.tileSize, "16");

// An image and the host's canvas.
const image = new Image();
image.dataset.originalSrc = "a.png";
assert.equal(image.getAttribute("data-original-src"), "a.png");
const canvas = document.createElement("canvas");
canvas.dataset.layer = "ui";
assert.equal(canvas.getAttribute("data-layer"), "ui", "the host canvas's dataset is its attributes");
assert.equal(canvas.dataset.layer, "ui");

console.log("dataset: all checks passed");
