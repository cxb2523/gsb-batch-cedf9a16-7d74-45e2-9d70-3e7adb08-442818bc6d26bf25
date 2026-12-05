// Walking the tree (src/element.js): firstChild, lastChild, next/previousSibling, hasChildNodes and the element-only
// firstElementChild, lastElementChild, childElementCount, next/previousElementSibling -- on the adapter's elements and
// on the runtime's canvas, which is not a Node. An element had none of them, so `div.firstChild` after
// `div.innerHTML = markup`, how a page turns markup into an element, was undefined.
import assert from "node:assert/strict";

globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => ({ width: 300, height: 150, toDataURL: () => "data:,", getContext() { return {}; } }),
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
};
await import("../src/index.js");
const { document } = globalThis;

const host = document.createElement("div");
host.innerHTML = "text<b>bold</b><canvas></canvas><i>last</i>tail";
assert.equal(host.hasChildNodes(), true);
assert.equal(host.firstChild.nodeType, 3, "the first child node is the text");
assert.equal(host.firstChild.textContent, "text");
assert.equal(host.lastChild.textContent, "tail");
assert.equal(host.firstElementChild.tagName, "B", "the first element skips the text");
assert.equal(host.lastElementChild.tagName, "I");
assert.equal(host.childElementCount, 3);
const bold = host.firstElementChild;
const canvas = bold.nextSibling;
assert.equal(canvas.tagName, "CANVAS");
assert.equal(canvas.previousSibling, bold, "the runtime's canvas has its siblings");
assert.equal(canvas.nextElementSibling.tagName, "I");
assert.equal(canvas.previousElementSibling, bold);
assert.equal(canvas.firstChild, null, "and no children");
assert.equal(canvas.hasChildNodes(), false);
assert.equal(bold.previousElementSibling, null, "text before it is not an element");
assert.equal(bold.previousSibling.textContent, "text");
assert.equal(host.lastElementChild.nextElementSibling, null);
assert.equal(host.lastElementChild.nextSibling.textContent, "tail");

const lone = document.createElement("span");
assert.equal(lone.firstChild, null);
assert.equal(lone.nextSibling, null, "no parent: no siblings");
assert.equal(lone.previousElementSibling, null);
assert.equal(lone.hasChildNodes(), false);
assert.equal(lone.childElementCount, 0);

const fragment = document.createDocumentFragment();
fragment.appendChild(document.createElement("p"));
assert.equal(fragment.firstChild.tagName, "P", "a fragment still has them");
assert.equal(fragment.firstElementChild.tagName, "P");

// toggleAttribute is every element's (DOM 4.9): lil-gui disables a controller's widget with it.
{
  const button = document.createElement("button");
  assert.equal(button.toggleAttribute("disabled"), true);
  assert.equal(button.getAttribute("disabled"), "");
  assert.equal(button.toggleAttribute("disabled"), false);
  assert.equal(button.hasAttribute("disabled"), false);
  assert.equal(button.toggleAttribute("disabled", false), false, "force false keeps it absent");
  assert.equal(button.toggleAttribute("disabled", true), true);
  assert.equal(button.toggleAttribute("disabled", true), true, "force true keeps it present");
  assert.equal(button.getAttribute("disabled"), "");
}

console.log("node-tree tests: all passed");
