// ParentNode's prepend/append/replaceChildren and ChildNode's before/after/replaceWith, and Node.replaceChild, on the
// adapter's elements, a fragment and a host canvas -- the order DOM's algorithms give, strings as Text nodes.

import assert from "node:assert/strict";

globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => ({ width: 0, height: 0, style: {}, getContext: () => ({}), toDataURL: () => "data:," }),
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
};
await import("../src/index.js");
const { default: DOMException } = await import("../src/dom-exception.js");
const { document } = globalThis;
const names = (node) => node.children.map((c) => (c.nodeType === 3 ? `"${c.textContent}"` : c.id));
const make = (id) => Object.assign(document.createElement("span"), { id });

// LittleJS's particle editor: a checkbox and a space before a label's text.
const label = document.createElement("label");
label.append("Loop");
const checkbox = make("box");
label.prepend(checkbox, " ");
assert.deepEqual(names(label), ["box", '" "', '"Loop"'], "prepend puts its nodes first, in order, strings as text");
assert.equal(checkbox.parentNode, label);
assert.equal(label.children[1].nodeType, 3);

const parent = document.createElement("div");
const [a, b, c, d] = ["a", "b", "c", "d"].map(make);
parent.append(a, b, c);
assert.deepEqual(names(parent), ["a", "b", "c"], "append adds its nodes at the end, in order");

b.after(d, "t");
assert.deepEqual(names(parent), ["a", "b", "d", '"t"', "c"], "after: right after the node");
b.before(c);
assert.deepEqual(names(parent), ["a", "c", "b", "d", '"t"'], "before: right before the node, moving a sibling");
// A sibling among the nodes is moved out of the way first: the place is the nearest one that is not.
c.before(a, c);
assert.deepEqual(names(parent), ["a", "c", "b", "d", '"t"'], "before with itself among the nodes keeps the order the nodes give");
b.after(b, c);
assert.deepEqual(names(parent), ["a", "b", "c", "d", '"t"'], "after with itself among the nodes");

const e = make("e");
d.replaceWith(e, "u");
assert.deepEqual(names(parent), ["a", "b", "c", "e", '"u"', '"t"'], "replaceWith: the nodes where it was");
assert.equal(d.parentNode, null, "the replaced node is out of the tree");
e.replaceWith(e);
assert.deepEqual(names(parent), ["a", "b", "c", "e", '"u"', '"t"'], "replaceWith itself changes nothing");
c.replaceWith(e);
assert.deepEqual(names(parent), ["a", "b", "e", '"u"', '"t"'], "replaceWith its next sibling");

const detached = make("x");
detached.before(make("y"));
detached.after(make("z"));
detached.replaceWith(make("w"));
assert.equal(detached.parentNode, null, "a node without a parent: before, after and replaceWith do nothing");

parent.replaceChildren(d, "v");
assert.deepEqual(names(parent), ["d", '"v"'], "replaceChildren: its nodes only");
assert.equal(a.parentNode, null);
parent.replaceChildren();
assert.deepEqual(names(parent), [], "replaceChildren with nothing empties it");

// Node.replaceChild.
parent.append(a, b, c);
assert.equal(parent.replaceChild(d, b), b, "replaceChild returns the replaced child");
assert.deepEqual(names(parent), ["a", "d", "c"]);
parent.replaceChild(c, d);
assert.deepEqual(names(parent), ["a", "c"], "replaceChild with the next sibling: it goes where the child was");
assert.throws(() => parent.replaceChild(d, b), (error) => error instanceof DOMException && error.name === "NotFoundError",
  "replaceChild of a node that is not a child is DOM's NotFoundError");

// A fragment is a ParentNode.
const fragment = document.createDocumentFragment();
fragment.append(make("f1"), "s");
fragment.prepend(make("f0"));
assert.deepEqual(names(fragment), ["f0", "f1", '"s"']);
parent.append(fragment);
assert.deepEqual(names(parent), ["a", "c", "f0", "f1", '"s"'], "a fragment's children are inserted, in order");
assert.deepEqual(names(fragment), [], "and it is left empty");

// The host's canvas: a child of the page's elements, and a parent of its fallback content.
const canvas = document.createElement("canvas");
const holder = document.createElement("div");
holder.append(canvas);
canvas.after(make("hud"));
canvas.before("label");
assert.deepEqual(holder.children.map((n) => (n === canvas ? "canvas" : n.nodeType === 3 ? n.textContent : n.id)),
  ["label", "canvas", "hud"], "a host canvas has before and after");
canvas.append("fallback");
assert.equal(canvas.children[0].textContent, "fallback", "and append, for its fallback content");

console.log("parent-child-node: all checks passed");
