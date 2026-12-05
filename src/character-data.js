// CharacterData, Text and Comment (DOM Standard 4.10-4.14): a node that holds a string. A text node was a plain object
// with a textContent and a nodeValue, so setting its `data` changed nothing a page could observe. core-js 2 -- the
// babel-polyfill many webpack bundles carry -- replaces the global Promise when it cannot tell that rejections are
// tracked, and then runs its callbacks from a MutationObserver watching one text node whose data it toggles. Nothing
// reached that observer, so no callback of that Promise ever ran: GDevelop's dialogue extension (bondage.js) loaded one
// such bundle, and the page's next script waited on it forever.
//
// Every change goes through "replace data" (4.10), as the specification has it: a characterData record for the
// observers, then the text a <style> holds read again when the node is one of its children.
import { Node, HTMLStyleElement } from "./element.js";
import DOMException from "./dom-exception.js";
import { noteCharacterData } from "./mutation-observer.js";
import { styleSheetsChanged } from "./style-sheets.js";

// WebIDL `unsigned long`: ToUint32.
const unsignedLong = (value) => Number(value) >>> 0;

// [LegacyNullToEmptyString] DOMString: null is the empty string, anything else its string.
const nullToEmpty = (value) => (value === null ? "" : String(value));

export class CharacterData extends Node {
  #data;

  constructor(data) {
    super();
    this.#data = String(data);
  }

  get data() { return this.#data; }
  set data(value) { this.#replace(0, this.#data.length, nullToEmpty(value)); }
  get nodeValue() { return this.#data; }
  set nodeValue(value) { this.data = value; }
  get textContent() { return this.#data; }
  set textContent(value) { this.data = value; }
  get length() { return this.#data.length; }

  substringData(offset, count) {
    const at = this.#offset(unsignedLong(offset), "substringData");
    return this.#data.substring(at, at + unsignedLong(count));
  }
  appendData(data) { this.#replace(this.#data.length, 0, String(data)); }
  insertData(offset, data) { this.#replace(this.#offset(unsignedLong(offset), "insertData"), 0, String(data)); }
  deleteData(offset, count) { this.#replace(this.#offset(unsignedLong(offset), "deleteData"), unsignedLong(count), ""); }
  replaceData(offset, count, data) {
    this.#replace(this.#offset(unsignedLong(offset), "replaceData"), unsignedLong(count), String(data));
  }

  // A node that holds a string holds no nodes (DOM 4.2.3, "ensure pre-insert validity").
  appendChild() { throw this.#holdsNoNodes("appendChild"); }
  insertBefore() { throw this.#holdsNoNodes("insertBefore"); }
  replaceChild() { throw this.#holdsNoNodes("replaceChild"); }

  cloneNode() { return new this.constructor(this.#data); }

  #offset(offset, method) {
    if (offset > this.#data.length) {
      throw new DOMException(`Failed to execute '${method}' on 'CharacterData': The offset ${offset} is greater than the node's length (${this.#data.length}).`, "IndexSizeError");
    }
    return offset;
  }

  #holdsNoNodes(method) {
    return new DOMException(`Failed to execute '${method}' on 'Node': This node type does not support this method.`, "HierarchyRequestError");
  }

  // "Replace data": `count` code units at `offset` (no further than the end) become `data`.
  #replace(offset, count, data) {
    const old = this.#data;
    noteCharacterData(this, old);
    this.#data = old.slice(0, offset) + data + old.slice(offset + Math.min(count, old.length - offset));
    if (this.parentNode instanceof HTMLStyleElement) styleSheetsChanged();
  }
}

export class Text extends CharacterData {
  constructor(data = "") { super(data); }
  get nodeType() { return 3; }
  get nodeName() { return "#text"; }

  // The text of this node and the text nodes next to it, in order.
  get wholeText() {
    const siblings = this.parentNode ? this.parentNode.children : [this];
    let first = siblings.indexOf(this);
    while (first > 0 && siblings[first - 1] instanceof Text) first--;
    let text = "";
    for (let i = first; i < siblings.length && siblings[i] instanceof Text; i++) text += siblings[i].data;
    return text;
  }

  // The text after `offset` moved into a new node, inserted after this one when it has a parent.
  splitText(offset) {
    const at = unsignedLong(offset);
    if (at > this.length) {
      throw new DOMException(`Failed to execute 'splitText' on 'Text': The offset ${at} is larger than the Text node's length.`, "IndexSizeError");
    }
    const rest = new Text(this.data.slice(at));
    const parent = this.parentNode;
    if (parent) {
      const siblings = parent.children;
      const next = siblings[siblings.indexOf(this) + 1] || null;
      if (next) parent.insertBefore(rest, next);
      else parent.appendChild(rest);
    }
    this.deleteData(at, this.length - at);
    return rest;
  }
}

export class Comment extends CharacterData {
  constructor(data = "") { super(data); }
  get nodeType() { return 8; }
  get nodeName() { return "#comment"; }
}
