// Text and Comment nodes (src/character-data.js): data, nodeValue and textContent are one string, changed through the
// DOM Standard's "replace data" with its IndexSizeError; each change is a characterData record for a MutationObserver;
// a <style>'s text read again when its text node changes. core-js 2 (babel-polyfill, in many webpack bundles) runs its
// own Promise's callbacks from an observer of one text node whose data it toggles; with a text node that was a plain
// object, none of them ever ran, and a page that loaded such a bundle (GDevelop's dialogue extension) stopped there.
import assert from "node:assert/strict";

globalThis.reportError = (error) => { throw error; };
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => ({ width: 390, height: 844, getContext() { return {}; } }),
};
const { default: document } = await import("../src/document.js");
globalThis.document = document;
const { CharacterData, Text, Comment } = await import("../src/character-data.js");
const { Node } = await import("../src/element.js");
const { MutationObserver } = await import("../src/mutation-observer.js");
const { cascadedValue } = await import("../src/style-sheets.js");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// One string, three names; a Text and a Comment are nodes of their own type.
{
  const text = document.createTextNode("score");
  assert.ok(text instanceof Text && text instanceof CharacterData && text instanceof Node);
  assert.equal(text.nodeType, 3);
  assert.equal(text.nodeName, "#text");
  assert.equal(text.data, "score");
  assert.equal(text.nodeValue, "score");
  assert.equal(text.textContent, "score");
  assert.equal(text.length, 5);
  text.data = "lives";
  assert.equal(text.textContent, "lives");
  text.nodeValue = "time";
  assert.equal(text.data, "time");
  text.textContent = null;
  assert.equal(text.data, "", "null is the empty string, as [LegacyNullToEmptyString] has it");
  text.data = 12;
  assert.equal(text.data, "12");
  assert.equal(document.createTextNode(null).data, "null", "createTextNode takes a plain DOMString");
  assert.equal(new Text().data, "");

  const comment = document.createComment("note");
  assert.ok(comment instanceof Comment && comment instanceof CharacterData);
  assert.equal(comment.nodeType, 8);
  assert.equal(comment.nodeName, "#comment");
  assert.equal(comment.data, "note");
}

// "Replace data" and its four methods: the offset may be the length but not beyond it; a count past the end stops there.
{
  const text = new Text("Hello");
  text.appendData(" world");
  assert.equal(text.data, "Hello world");
  text.insertData(5, ",");
  assert.equal(text.data, "Hello, world");
  text.deleteData(5, 1);
  assert.equal(text.data, "Hello world");
  text.replaceData(6, 99, "there");
  assert.equal(text.data, "Hello there");
  assert.equal(text.substringData(6, 3), "the");
  assert.equal(text.substringData(6, 100), "there");
  text.insertData(text.length, "!");
  assert.equal(text.data, "Hello there!");
  for (const call of [() => text.insertData(13, "x"), () => text.deleteData(13, 1), () => text.substringData(13, 1), () => text.replaceData(99, 0, "")]) {
    assert.throws(call, (error) => error.name === "IndexSizeError");
  }
  text.deleteData(0, 6);
  assert.equal(text.data, "there!");
}

// A characterData record for each change: on the node itself, or from an ancestor with subtree; the old value only when
// asked for; an observer of childList alone hears nothing.
{
  const div = document.createElement("div");
  const text = document.createTextNode("a");
  div.appendChild(text);
  const own = [];
  const deep = [];
  const children = [];
  new MutationObserver((records) => own.push(...records)).observe(text, { characterData: true });
  new MutationObserver((records) => deep.push(...records)).observe(div, { characterData: true, characterDataOldValue: true, subtree: true });
  new MutationObserver((records) => children.push(...records)).observe(div, { childList: true });
  text.data = "b";
  text.appendData("c");
  assert.equal(own.length, 0, "records wait for the microtask");
  await Promise.resolve();
  assert.deepEqual(own.map((r) => [r.type, r.target, r.oldValue]), [["characterData", text, null], ["characterData", text, null]]);
  assert.deepEqual(deep.map((r) => r.oldValue), ["a", "b"]);
  assert.equal(children.length, 0);
}

// core-js 2's microtask, as its Promise schedules callbacks without a native one it trusts.
{
  const queue = [];
  let toggle = true;
  const node = document.createTextNode("");
  new MutationObserver(() => { while (queue.length) queue.shift()(); }).observe(node, { characterData: true });
  const microtask = (fn) => { queue.push(fn); node.data = toggle = !toggle; };
  const ran = [];
  microtask(() => ran.push(1));
  microtask(() => ran.push(2));
  assert.deepEqual(ran, []);
  await tick();
  assert.deepEqual(ran, [1, 2], "both callbacks ran, after the script that queued them");
}

// A <style>'s text node changed: the cascade reads the new text.
{
  const style = document.createElement("style");
  const css = document.createTextNode("#box { width: 10px }");
  style.appendChild(css);
  document.head.appendChild(style);
  const box = document.createElement("div");
  box.id = "box";
  document.body.appendChild(box);
  assert.equal(cascadedValue(box, "width"), "10px");
  css.data = "#box { width: 20px }";
  assert.equal(cascadedValue(box, "width"), "20px");
  document.head.removeChild(style);
  document.body.removeChild(box);
}

// A node that holds a string holds no nodes; splitText, wholeText, cloneNode; markup's text is Text.
{
  const text = new Text("ab");
  assert.throws(() => text.appendChild(new Text("c")), (error) => error.name === "HierarchyRequestError");
  assert.equal(text.firstChild, null);
  assert.equal(text.hasChildNodes(), false);

  const p = document.createElement("p");
  const whole = document.createTextNode("Hello world");
  p.appendChild(whole);
  const rest = whole.splitText(5);
  assert.equal(whole.data, "Hello");
  assert.equal(rest.data, " world");
  assert.equal(whole.nextSibling, rest);
  assert.equal(rest.parentNode, p);
  assert.equal(whole.wholeText, "Hello world");
  assert.throws(() => whole.splitText(6), (error) => error.name === "IndexSizeError");

  const copy = rest.cloneNode();
  assert.ok(copy instanceof Text);
  assert.equal(copy.data, " world");
  assert.equal(copy.parentNode, null);

  const div = document.createElement("div");
  div.innerHTML = "<b>bold</b> plain";
  assert.ok(div.lastChild instanceof Text);
  assert.equal(div.lastChild.data, " plain");
  div.lastChild.data = " changed";
  assert.equal(div.innerHTML, "<b>bold</b> changed");
}

console.log("character-data tests passed");
