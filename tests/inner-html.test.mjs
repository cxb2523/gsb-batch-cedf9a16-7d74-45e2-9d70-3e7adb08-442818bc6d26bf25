// innerHTML as markup (DOM Parsing 2.4) and DocumentFragment (DOM 4.7), on the adapter's elements.

import assert from "node:assert/strict";

globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => ({ width: 0, height: 0, style: {}, getContext: () => ({}), toDataURL: () => "data:," }),
  getFileSystemManager: () => ({ readFileSync: () => "" }),
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
};
await import("../src/index.js");
const { document } = globalThis;

// Modernizr 1.5's test for an Internet Explorer that cannot style unknown elements: one child, so no shiv.
const probe = document.createElement("div");
probe.innerHTML = "<elem></elem>";
assert.equal(probe.childNodes.length, 1);
assert.equal(probe.firstChild ? probe.firstChild.tagName : probe.children[0].tagName, "ELEM");

// Setting replaces the children; reading writes them back out.
const div = document.createElement("div");
div.appendChild(document.createElement("span"));
div.innerHTML = 'Score: <b id="score" class="big">10</b> &amp; <br>more';
assert.deepEqual(div.children.map((c) => (c.nodeType === 3 ? `#${c.textContent}` : c.tagName)), ["#Score: ", "B", "# & ", "BR", "#more"]);
assert.equal(document.getElementById("score"), null, "a detached element is not in the document");
document.body.appendChild(div);
assert.equal(document.getElementById("score").textContent ?? document.getElementById("score").children[0].textContent, "10");
assert.equal(div.innerHTML, 'Score: <b id="score" class="big">10</b> &amp; <br>more');
div.innerHTML = "";
assert.equal(div.children.length, 0);
div.innerHTML = null;
assert.equal(div.innerHTML, "");
// The old children are detached.
div.innerHTML = "<i>a</i>";
const italic = div.children[0];
div.innerHTML = "plain";
assert.equal(italic.parentNode, null);
assert.equal(div.innerHTML, "plain");
// Properties set on an element are written as its attributes; a script's text is written as it is.
const holder = document.createElement("div");
const made = document.createElement("canvas");
const span = document.createElement("span");
span.id = "hud";
span.className = "top";
holder.appendChild(span);
assert.equal(holder.innerHTML, '<span id="hud" class="top"></span>');
assert.equal(made.nodeType, 1);
const style = document.createElement("style");
style.innerHTML = "a > b { color: red }";
assert.equal(style.innerHTML, "a > b { color: red }");

// A fragment: its children move into place, in order, and it is left empty.
const fragment = document.createDocumentFragment();
assert.equal(fragment.nodeType, 11);
assert.equal(fragment.nodeName, "#document-fragment");
assert.ok(fragment instanceof globalThis.DocumentFragment);
const a = fragment.appendChild(document.createElement("a"));
const c = fragment.appendChild(document.createElement("code"));
const list = document.createElement("ul");
const last = list.appendChild(document.createElement("li"));
assert.equal(list.appendChild(fragment), fragment);
assert.deepEqual(list.children.map((n) => n.tagName), ["LI", "A", "CODE"]);
assert.equal(fragment.children.length, 0);
assert.equal(a.parentNode, list);
const second = document.createDocumentFragment();
second.appendChild(document.createElement("em"));
second.appendChild(document.createElement("strong"));
list.insertBefore(second, last);
assert.deepEqual(list.children.map((n) => n.tagName), ["EM", "STRONG", "LI", "A", "CODE"]);
assert.equal(c.parentNode, list);

console.log("inner-html: ok");
