// Minimal DOM node tree.
// Real games rarely walk the DOM tree, but engines (Cocos/Egret/Pixi) do call
// appendChild / removeChild / parentNode during canvas setup. We track
// parent + children just well enough to make those calls non-throwing.

import { CSSStyleDeclaration } from "./css-style.js";
import { pointerCaptureMethods } from "./pointer.js";
import { ClassList } from "./class-list.js";
import { byTagName, byClassName, byId, queryAll, queryFirst, matches, closest } from "./query.js";
import EventTarget from "./event-target.js";
import DOMException from "./dom-exception.js";
import { hostImages } from "./image-registry.js";
import { setDocumentBase, withinPackage } from "./origin.js";
import { parseHtmlFragment, serializeChildren } from "./html-fragment.js";
import { reportException } from "./report.js";
import { datasetOf } from "./dataset.js";
import { noteAttribute, noteChildList } from "./mutation-observer.js";
import { blurElement, moveFocus } from "./focus.js";
import { isStyleSheetLink, sheetFor, styleSheetsChanged, styleText } from "./style-sheets.js";

// Browser boot pages commonly load the engine/game via a `<script src>` that
// webpack/rollup emit (e.g. Phaser/Egret HTML output: an index.html whose only
// job is `<script src="main.<hash>.js">`). A mini-game host has no HTML parser,
// so nothing loads that chunk and the game never boots. Mini-game runtimes
// (correctly, as the reference platform does) forbid loading REMOTE scripts, but a script that
// points at a LOCAL file bundled inside the game package is safe: read it via
// the host filesystem and execute it in global scope, then fire the element's
// `load` event so the boot sequence continues. Remote (http/https) srcs are
// refused. This runs once per connected <script src>, deferred to a microtask
// so an `onload` assigned right after `appendChild` is observed.
//
// As HTML runs a script element: a script that cannot be had fires `error` and runs nothing; one that runs and throws
// has its exception reported, and its `load` still fires (the script was fetched and executed -- that is what `load`
// says); an `onload` or `load` listener that throws is reported too. All three were one failure: a loader whose own
// `onload` threw (a Unity build's, on a URL it could not make) was logged as a script that failed to load, its `error`
// fired, and nothing that watches for errors heard of it.
// The first `<base href>` in the document sets its base URL (origin.js), as in HTML -- when it enters the document with
// its href, or when the href is given to it there.
let baseElement = null;
function maybeSetBase(node) {
  if (!node || node.tagName !== "BASE" || (baseElement && baseElement !== node)) return;
  const href = typeof node.getAttribute === "function" ? node.getAttribute("href") : null;
  if (href == null) return;
  baseElement = node;
  setDocumentBase(String(href));
}

// A style sheet <link> entering the document: its file read from the package now, so the rules apply before the
// scripts after it run -- in the page it came from, a style sheet in the markup holds back the scripts that follow it --
// and `load` (or `error`, for a file that cannot be had) fired after, as a browser fires it. style-sheets.js cascades
// what it read. The file is read again when the link's href changes while it is in the document.
function maybeLoadStyleSheet(node) {
  if (!node || node.tagName !== "LINK" || !isStyleSheetLink(node)) return;
  const href = node.getAttribute("href") ?? (typeof node.href === "string" ? node.href : null);
  if (href === null || href === "" || node._styleSheetHref === href) return;
  node._styleSheetHref = href;
  let failure = null;
  try {
    const src = withinPackage(String(href));
    if (/^(https?:)?\/\//i.test(src) || /^data:/i.test(src)) throw new Error("non-local style sheet blocked");
    const path = src.replace(/^\.?\//, "").split("?")[0].split("#")[0];
    const fs = typeof migo !== "undefined" && migo.getFileSystemManager && migo.getFileSystemManager();
    if (!fs || typeof fs.readFileSync !== "function") throw new Error("no filesystem manager to read a local style sheet");
    node._styleSheetText = String(fs.readFileSync(path, "utf8"));
  } catch (e) {
    console.warn("[migo-web-adapter] the style sheet " + href + " could not be loaded:", e);
    node._styleSheetText = null;
    failure = e;
  }
  styleSheetsChanged();
  Promise.resolve().then(() => fireScriptEvent(node, failure ? "error" : "load", failure));
}

/// What an inserted node brings into the tree: its scripts run, a <base> sets the base URL, style sheets are read.
function inserted(node) {
  styleSheetsChanged();
  maybeLoadScript(node);
  maybeSetBase(node);
  const visit = (n, depth) => {
    maybeLoadStyleSheet(n);
    if (depth < 64 && n && n.children) for (const child of n.children) if (child && child.nodeType !== 3) visit(child, depth + 1);
  };
  visit(node, 0);
}

// The page's scripts run in a browser's global scope. The runtime's global object also has the platform's module
// functions, `require` and `define`, for a package's own modules. A browser has neither, and a page tests for them:
// GDevelop's runtime asks `typeof require == "function" ? require("electron") : null` to know whether it runs in
// Electron, and the runtime's require threw on a module that is not in the package, so every GDevelop game with a
// leaderboard or player login stopped there. The entry this adapter runs in may still use them before the page starts
// (a package's `require("./js/main.js")`). They are taken away when the page's first script runs. Only the platform's
// are taken: own, configurable and not enumerable, as the runtime defines them.
let inPageScope = false;
function enterPageScope() {
  if (inPageScope) return;
  inPageScope = true;
  for (const name of ["require", "define"]) {
    const own = Object.getOwnPropertyDescriptor(globalThis, name);
    if (own && own.configurable && !own.enumerable) delete globalThis[name];
  }
}

function maybeLoadScript(node) {
  if (!node || node.tagName !== "SCRIPT" || !node.src || node._migoLoaded) return;
  node._migoLoaded = true;
  Promise.resolve().then(() => {
    const src = withinPackage(String(node.src));
    let code;
    let path;
    try {
      if (/^(https?:)?\/\//i.test(src) || /^data:/i.test(src)) {
        throw new Error("non-local script blocked");
      }
      path = src.replace(/^\.?\//, "").split("?")[0].split("#")[0];
      const fs = typeof migo !== "undefined" && migo.getFileSystemManager && migo.getFileSystemManager();
      if (!fs || typeof fs.readFileSync !== "function") {
        throw new Error("no filesystem manager to read local script");
      }
      code = fs.readFileSync(path, "utf8");
    } catch (e) {
      console.warn("[migo-web-adapter] the script " + src + " could not be loaded:", e);
      fireScriptEvent(node, "error", e);
      return;
    }
    enterPageScope();
    if (isModuleScript(node)) {
      // A module script (`type="module"`, how a Vite build loads its game): the runtime's module loader evaluates it --
      // its imports, import.meta, top-level await -- relative to the package root, where the entry this adapter runs in
      // is. As HTML has it, `load` fires once the module ran, whether or not it threw, and what it threw is reported.
      // A specifier the bundler cannot read: given `"./" + path` itself, esbuild bundles every file under src/ as the
      // modules that could match, and the import looks there instead of asking the runtime.
      const specifier = "./" + path;
      import(specifier).then(
        () => fireScriptEvent(node, "load"),
        (e) => {
          reportException(e);
          fireScriptEvent(node, "load");
        },
      );
      return;
    }
    // While it runs, `document.currentScript` is this element (HTML: the classic script being executed; null for a
    // module and between scripts). Emscripten finds its .wasm beside `document.currentScript.src`: without it,
    // LittleJS's Box2D asked for box2d.wasm.wasm beside the page instead of in dist/, and got a 404.
    const doc = globalThis.document;
    const previous = doc ? doc.currentScript : null;
    if (doc) doc.currentScript = node;
    try {
      runClassicScript(code, path);
    } catch (e) {
      reportException(e);
    } finally {
      if (doc) doc.currentScript = previous == null ? null : previous;
    }
    fireScriptEvent(node, "load");
  });
}

// A classic script in the global scope. HTML runs each one as a Script, so a top-level let, const or class of one is a
// binding every later script reads -- LittleJS's examples declare their settings as top-level consts in one script and
// read them in the next. The runtime's `Symbol.for("migo.evaluateScript")` compiles it so (migo-engine #998); where
// it has none, an indirect eval still runs it in the global scope (webpack and engine bundles are top-level IIFEs that
// install globals), its own lexical declarations kept to itself.
const evaluateScript = globalThis[Symbol.for("migo.evaluateScript")];
function runClassicScript(code, path) {
  if (typeof evaluateScript === "function") return evaluateScript(code, "https://game/" + path);
  return (0, eval)(code);
}

// `type` as the element's property or its attribute: a page's markup sets the attribute, a loader the property.
function isModuleScript(node) {
  const type = node.type !== undefined && node.type !== null && node.type !== ""
    ? node.type
    : typeof node.getAttribute === "function" ? node.getAttribute("type") : null;
  return String(type || "").trim().toLowerCase() === "module";
}

// The element's `on<type>` handler, then its listeners; whatever either throws is reported, and the rest still run.
function fireScriptEvent(node, type, error) {
  const handler = node["on" + type];
  if (typeof handler === "function") {
    try {
      type === "error" ? handler.call(node, error) : handler.call(node);
    } catch (e) {
      reportException(e);
    }
  }
  if (node.dispatchEvent) node.dispatchEvent({ type });
}

export class Node extends EventTarget {
  constructor() {
    super();
    this.children = [];
    this.childNodes = this.children;
    this.parentNode = null;
  }

  // The document an element was made by: the page's, unless a DOMParser's document took it (dom-parser.js sets it).
  // Konva builds its stage's content with `container.ownerDocument.createElement('div')`, and threw on a null.
  get ownerDocument() {
    return this._ownerDocument !== undefined ? this._ownerDocument : (globalThis.document || null);
  }

  set ownerDocument(document) {
    this._ownerDocument = document;
  }

  // The parent, when it is an element (Defold's loader removes its progress bar through it).
  get parentElement() {
    const parent = this.parentNode;
    return parent && parent.nodeType === 1 ? parent : null;
  }

  // The root of the tree this node is in: the document when it is attached under it, else the topmost ancestor
  // (the node itself when it has none). three.js's OrbitControls asks it to find where to listen for pointer-up.
  getRootNode() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node;
  }

  appendChild(node) {
    if (!node) return null;
    // A DocumentFragment is not itself inserted: its children are, in order, and it is left empty.
    if (node.nodeType === 11) {
      for (const child of node.children.slice()) this.appendChild(child);
      return node;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    const previous = this.children.length ? this.children[this.children.length - 1] : null;
    this.children.push(node);
    node.parentNode = this;
    noteChildList(this, [node], [], previous, null);
    inserted(node);
    return node;
  }

  removeChild(node) {
    const i = this.children.indexOf(node);
    if (i !== -1) {
      const previous = i > 0 ? this.children[i - 1] : null;
      const next = i + 1 < this.children.length ? this.children[i + 1] : null;
      this.children.splice(i, 1);
      node.parentNode = null;
      noteChildList(this, [], [node], previous, next);
      styleSheetsChanged();
    }
    return node;
  }

  insertBefore(newNode, refNode) {
    if (!refNode) return this.appendChild(newNode);
    const i = this.children.indexOf(refNode);
    if (i === -1) return this.appendChild(newNode);
    if (newNode && newNode.nodeType === 11) {
      for (const child of newNode.children.slice()) this.insertBefore(child, refNode);
      return newNode;
    }
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    const at = this.children.indexOf(refNode);
    this.children.splice(at, 0, newNode);
    newNode.parentNode = this;
    noteChildList(this, [newNode], [], at > 0 ? this.children[at - 1] : null, refNode);
    inserted(newNode);
    return newNode;
  }

  // Node.replaceChild (DOM 4.4): `node` where `child` was, `child` returned out of the tree. When `node` is the
  // sibling after `child` it goes where `child` was, not before itself.
  replaceChild(node, child) {
    if (!child || child.parentNode !== this) {
      throw new DOMException("Failed to execute 'replaceChild' on 'Node': The node to be replaced is not a child of this node.", "NotFoundError");
    }
    replaceIn(this, child, node);
    return child;
  }

  cloneNode() { return null; }

  // ChildNode.remove(): out of its parent, if it has one. PixiJS v8 removes the elements it created this way (a
  // detached element is a no-op, as in a browser), and a game whose frame callback called it threw on every frame.
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  // Lookups in this node's own subtree (query.js).
  getElementsByTagName(name) { return byTagName(this, name); }
  getElementsByClassName(names) { return byClassName(this, names); }
  getElementById(id) { return byId(this, id); }
  querySelector(selector) { return queryFirst(this, selector); }
  querySelectorAll(selector) { return queryAll(this, selector); }
  matches(selector) { return matches(this, selector); }
  closest(selector) { return closest(this, selector); }

  // `node.contains(other)` — engines (e.g. PixiJS CanvasSource) call
  // `document.body.contains(canvas)` to decide if a canvas is live in the DOM.
  contains(node) {
    if (node == null) return false;
    if (node === this) return true;
    for (const c of this.children) {
      if (c === node || (typeof c.contains === "function" && c.contains(node))) return true;
    }
    return false;
  }
}

// Walking the tree (DOM 4.4, and ParentNode / NonDocumentTypeChildNode's element-only ones): an element had none of them
// -- only a DocumentFragment had firstChild -- so `div.firstChild` after `div.innerHTML = markup`, how a page turns
// markup into an element, was undefined. A node's `children` here are all its child nodes, text included; the
// element-only members skip what is not an element. The runtime's canvas, which is not a Node, gets them too (canvas.js).
const isElementNode = (node) => !!node && node.nodeType === 1;
const siblingsOf = (node) => {
  const parent = node.parentNode;
  return parent && Array.isArray(parent.children) ? parent.children : null;
};
export const treeAccessors = {
  firstChild: { get() { return (this.children && this.children[0]) || null; } },
  lastChild: { get() { const c = this.children || []; return c[c.length - 1] || null; } },
  nextSibling: { get() { const s = siblingsOf(this); const i = s ? s.indexOf(this) : -1; return i === -1 ? null : s[i + 1] || null; } },
  previousSibling: { get() { const s = siblingsOf(this); const i = s ? s.indexOf(this) : -1; return i <= 0 ? null : s[i - 1]; } },
  firstElementChild: { get() { return (this.children || []).find(isElementNode) || null; } },
  lastElementChild: { get() { return (this.children || []).findLast(isElementNode) || null; } },
  childElementCount: { get() { return (this.children || []).filter(isElementNode).length; } },
  nextElementSibling: {
    get() { const s = siblingsOf(this); const i = s ? s.indexOf(this) : -1; return i === -1 ? null : s.slice(i + 1).find(isElementNode) || null; },
  },
  previousElementSibling: {
    get() { const s = siblingsOf(this); const i = s ? s.indexOf(this) : -1; return i <= 0 ? null : s.slice(0, i).findLast(isElementNode) || null; },
  },
  hasChildNodes: { value() { return !!this.children && this.children.length > 0; }, writable: true },
};
for (const [name, descriptor] of Object.entries(treeAccessors)) {
  Object.defineProperty(Node.prototype, name, { configurable: true, ...descriptor });
}

// Element.insertAdjacentHTML, insertAdjacentElement and insertAdjacentText (DOM Parsing and Serialization 2.4, DOM 4.9),
// for the adapter's elements and the host's canvases alike. Defold's loader puts its progress bar after the canvas with
// `canvas.insertAdjacentHTML("afterend", ...)`; without it the start-up script threw and the engine was never fetched.
const ADJACENT_POSITIONS = ["beforebegin", "afterbegin", "beforeend", "afterend"];

function adjacentPosition(method, where) {
  const position = String(where).toLowerCase();
  if (!ADJACENT_POSITIONS.includes(position)) {
    throw new DOMException(`Failed to execute '${method}' on 'Element': The value provided ('${where}') is not one of ` +
      "'beforeBegin', 'afterBegin', 'beforeEnd', or 'afterEnd'.", "SyntaxError");
  }
  return position;
}

// A node that can hold children: the adapter's own, or a host canvas given the list a <canvas> has for its fallback content.
function withChildren(node) {
  if (!Array.isArray(node.children)) {
    const children = [];
    Object.defineProperty(node, "children", { value: children, configurable: true, writable: true });
    if (!("childNodes" in node)) Object.defineProperty(node, "childNodes", { value: children, configurable: true, writable: true });
  }
  return node;
}

const appendChildTo = (parent, child) => Node.prototype.appendChild.call(withChildren(parent), child);

// Where `position` puts nodes relative to `target`: the parent they go into and the node they go before (null: the end).
// Null when the position is outside the target and it has no parent to hold them.
function adjacentSlot(target, position) {
  if (position === "afterbegin") return { parent: withChildren(target), before: withChildren(target).children[0] || null };
  if (position === "beforeend") return { parent: withChildren(target), before: null };
  const parent = target.parentNode;
  if (!parent || parent.nodeType === 9) return null;
  const siblings = withChildren(parent).children;
  if (position === "beforebegin") return { parent, before: target };
  return { parent, before: siblings[siblings.indexOf(target) + 1] || null };
}

// Node's own methods, called on the parent: a host canvas has neither of its own.
const insertInSlot = (slot, node) => (slot.before
  ? Node.prototype.insertBefore.call(slot.parent, node, slot.before)
  : Node.prototype.appendChild.call(slot.parent, node));

// ParentNode's and ChildNode's methods (DOM 4.2.6, 4.2.8): prepend, append and replaceChildren on a node that holds
// others; before, after and replaceWith on one that has a parent. Each takes nodes and strings -- a string is a Text
// node of it -- and more than one go in as one DocumentFragment, in order. LittleJS's particle editor builds its panels
// with them (`label.prepend(checkbox, ' ')`, `row.after(picker, buttons)`), and stopped at the first.
function convertNodes(nodes) {
  const made = nodes.map((node) => (node !== null && typeof node === "object" && typeof node.nodeType === "number"
    ? node
    : globalThis.document.createTextNode(String(node))));
  if (made.length === 1) return made[0];
  const fragment = new DocumentFragment();
  for (const node of made) Node.prototype.appendChild.call(fragment, node);
  return fragment;
}

// DOM's "replace": `node` (a fragment's children, in order) where `child` is in `parent`, and `child` out of it.
function replaceIn(parent, child, node) {
  if (node === child) return;
  const siblings = withChildren(parent).children;
  let reference = siblings[siblings.indexOf(child) + 1] || null;
  if (reference === node) reference = siblings[siblings.indexOf(node) + 1] || null;
  Node.prototype.removeChild.call(parent, child);
  insertInSlot({ parent, before: reference }, node);
}

// The first sibling of `child`, going `step` (-1 earlier, 1 later) from it, that is not one of `nodes`: what a method
// inserting `nodes` beside `child` is placed against, since `nodes` are moved out of the way first.
function viableSibling(child, nodes, step) {
  const siblings = withChildren(child.parentNode).children;
  for (let i = siblings.indexOf(child) + step; i >= 0 && i < siblings.length; i += step) {
    if (!nodes.includes(siblings[i])) return siblings[i];
  }
  return null;
}

export const parentNodeMembers = {
  prepend(...nodes) {
    const node = convertNodes(nodes);
    insertInSlot({ parent: withChildren(this), before: withChildren(this).children[0] || null }, node);
  },
  append(...nodes) {
    insertInSlot({ parent: withChildren(this), before: null }, convertNodes(nodes));
  },
  replaceChildren(...nodes) {
    const node = convertNodes(nodes);
    for (const child of withChildren(this).children.slice()) Node.prototype.removeChild.call(this, child);
    insertInSlot({ parent: this, before: null }, node);
  },
};

export const childNodeMembers = {
  before(...nodes) {
    const parent = this.parentNode;
    if (!parent) return;
    const previous = viableSibling(this, nodes, -1);
    const node = convertNodes(nodes);
    const siblings = withChildren(parent).children;
    insertInSlot({ parent, before: (previous ? siblings[siblings.indexOf(previous) + 1] : siblings[0]) || null }, node);
  },
  after(...nodes) {
    const parent = this.parentNode;
    if (!parent) return;
    const next = viableSibling(this, nodes, 1);
    insertInSlot({ parent, before: next }, convertNodes(nodes));
  },
  replaceWith(...nodes) {
    const parent = this.parentNode;
    if (!parent) return;
    const next = viableSibling(this, nodes, 1);
    const node = convertNodes(nodes);
    if (this.parentNode === parent) replaceIn(parent, this, node);
    else insertInSlot({ parent, before: next }, node);
  },
  // Out of its parent, if it has one. The runtime's canvas, which is not a Node, has it from here: a page that took its
  // canvas out of the document with `canvas.remove()` threw.
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  },
};

export const insertAdjacentMembers = {
  insertAdjacentHTML(position, text) {
    const where = adjacentPosition("insertAdjacentHTML", position);
    const slot = adjacentSlot(this, where);
    if (!slot) {
      throw new DOMException("Failed to execute 'insertAdjacentHTML' on 'Element': The element has no parent.", "NoModificationAllowedError");
    }
    for (const node of parseHtmlFragment(String(text), globalThis.document, appendChildTo)) insertInSlot(slot, node);
  },
  insertAdjacentElement(position, element) {
    const where = adjacentPosition("insertAdjacentElement", position);
    if (!element || typeof element !== "object" || element.nodeType !== 1) {
      throw new TypeError("Failed to execute 'insertAdjacentElement' on 'Element': parameter 2 is not of type 'Element'.");
    }
    const slot = adjacentSlot(this, where);
    if (!slot) return null;
    insertInSlot(slot, element);
    return element;
  },
  insertAdjacentText(position, data) {
    const where = adjacentPosition("insertAdjacentText", position);
    const slot = adjacentSlot(this, where);
    if (slot) insertInSlot(slot, globalThis.document.createTextNode(String(data)));
  },
};

export class Element extends Node {
  constructor() {
    super();
    this.style = new CSSStyleDeclaration();
    this.classList = new ClassList(this);
    this.className = "";
    this.id = "";
    this.clientLeft = 0;
    this.clientTop = 0;
    this.scrollLeft = 0;
    this.scrollTop = 0;
  }

  // ELEMENT_NODE, as Node.prototype.nodeType answers for an element (a host canvas carries the same, canvas.js).
  get nodeType() { return 1; }

  // Its data-* attributes (dataset.js).
  get dataset() { return this._dataset || (this._dataset = datasetOf(this)); }
}

// DocumentFragment (DOM 4.7): a node with no parent that holds others until it is inserted, when its children are moved
// into place and it is left empty. `document.createDocumentFragment()` makes one; jQuery builds markup in one, and
// Modernizr 1.5's HTML5 shiv asked for one before anything else and threw when the document had no such method.
export class DocumentFragment extends Node {
  get nodeType() { return 11; }
  get nodeName() { return "#document-fragment"; }
}

// Whether `element`'s kind reads attribute `name` itself, through an accessor of its own that reflects it -- an
// <input>'s `type`, `value`, `disabled` (text-control.js lists them as `reflectedAttributes`): then setAttribute writes
// no property of that name. Written, `value` would have become the input's current value, which the attribute is not:
// the attribute is its default value. Nor is a property written that has a getter and no setter (a <textarea>'s
// `type`): in a class's strict code the write threw, and GDevelop sets every text input's `type` attribute. Other
// accessors still hear setAttribute, as an image's `src` starts its load.
const reflectedByAccessor = (element, name) => {
  const names = element.constructor && element.constructor.reflectedAttributes;
  if (names && names.has(name)) return true;
  for (let proto = Object.getPrototypeOf(element); proto; proto = Object.getPrototypeOf(proto)) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    if (descriptor) return typeof descriptor.get === "function" && typeof descriptor.set !== "function";
  }
  return false;
};

export default class HTMLElement extends Element {
  constructor(tagName = "") {
    super();
    this.tagName = String(tagName).toUpperCase();
    this.nodeName = this.tagName;
  }

  // innerHTML (DOM Parsing 2.4): setting it replaces the children with the nodes the markup describes; reading it
  // writes them back out. It was a plain string, so markup a script wrote made no elements: Modernizr 1.5 sets
  // `<elem></elem>` into a div and counts the children to tell an old Internet Explorer, counted none, and took the page
  // for one -- whose shiv then threw.
  get innerHTML() { return serializeChildren(this); }

  set innerHTML(markup) {
    for (const child of this.children.slice()) this.removeChild(child);
    const html = markup === null || markup === undefined ? "" : String(markup);
    if (html) for (const node of parseHtmlFragment(html, globalThis.document, appendChildTo)) this.appendChild(node);
  }

  get clientWidth() { return globalThis.innerWidth || 0; }
  get clientHeight() { return globalThis.innerHeight || 0; }
  get offsetWidth() { return this.clientWidth; }
  get offsetHeight() { return this.clientHeight; }

  // Attributes are strings in a map of their own; the ones engines also read as properties are mirrored (class -> className,
  // id, and any name that is a plain identifier -- `width`, `src`, `type` -- as a property). data-* are `dataset`, which
  // reads them here (dataset.js).
  setAttribute(name, value) {
    const key = String(name).toLowerCase();
    const text = String(value);
    const old = this.getAttribute(key);
    (this._attrs || (this._attrs = new Map())).set(key, text);
    noteAttribute(this, key, old);
    styleSheetsChanged();
    if (key === "class") this.className = text;
    else if (key === "id") this.id = text;
    else if (key === "style") this.style.cssText = text;
    else if (/^[a-z_$][a-z0-9_$]*$/.test(key) && !reflectedByAccessor(this, key)) this[key] = text;
    if (key === "href" && this.tagName === "BASE" && this.parentNode) maybeSetBase(this);
    if ((key === "href" || key === "rel") && this.tagName === "LINK" && this.parentNode) maybeLoadStyleSheet(this);
  }
  getAttribute(name) {
    const key = String(name).toLowerCase();
    if (this._attrs && this._attrs.has(key)) return this._attrs.get(key);
    if (key === "id") return this.id ? String(this.id) : null;
    if (key === "class") return this.className ? String(this.className) : null;
    return null;
  }
  removeAttribute(name) {
    const key = String(name).toLowerCase();
    const old = this.getAttribute(key);
    if (this._attrs) this._attrs.delete(key);
    if (old !== null) noteAttribute(this, key, old);
    styleSheetsChanged();
    if (key === "class") this.className = "";
    else if (key === "id") this.id = "";
    else if (/^[a-z_$][a-z0-9_$]*$/.test(key) && !reflectedByAccessor(this, key)) delete this[key];
  }
  hasAttribute(name) { return this.getAttribute(name) !== null; }
  // DOM 4.9: present unless `force` says otherwise -- added empty, or removed -- and whether it is present now. Every
  // element has it: lil-gui disables a controller with it, and three.js's examples build their panels with lil-gui.
  toggleAttribute(name, force) {
    const on = force === undefined ? !this.hasAttribute(name) : !!force;
    if (on && !this.hasAttribute(name)) this.setAttribute(name, "");
    else if (!on && this.hasAttribute(name)) this.removeAttribute(name);
    return on;
  }
  getAttributeNames() { return this._attrs ? [...this._attrs.keys()] : []; }

  getBoundingClientRect() {
    const w = this.clientWidth, h = this.clientHeight;
    return { top: 0, left: 0, right: w, bottom: h, width: w, height: h, x: 0, y: 0 };
  }

  // Focus decides where key events go (index.js, "Physical keyboard"): the element focused, else <body> (focus.js).
  focus() { moveFocus(this); }
  blur() { blurElement(this); }
  click() {}
}
for (const [name, value] of Object.entries({ ...insertAdjacentMembers, ...parentNodeMembers, ...childNodeMembers })) {
  Object.defineProperty(HTMLElement.prototype, name, { value, writable: true, configurable: true });
}
for (const [name, value] of Object.entries(parentNodeMembers)) {
  Object.defineProperty(DocumentFragment.prototype, name, { value, writable: true, configurable: true });
}

// <style>: its text is its text children's, and setting `textContent` or `innerHTML` replaces them with one -- its content
// is CSS, not markup. style-sheets.js reads it while the element is in the document.
export class HTMLStyleElement extends HTMLElement {
  constructor() { super("style"); }

  // Its CSSStyleSheet while it is in the document (cssom.js), else null.
  get sheet() { return sheetFor(this); }

  get textContent() { return styleText(this); }

  set textContent(value) {
    for (const child of this.children.slice()) this.removeChild(child);
    const text = value === null || value === undefined ? "" : String(value);
    if (text !== "") this.appendChild(globalThis.document.createTextNode(text));
  }

  get innerHTML() { return this.textContent; }

  set innerHTML(value) { this.textContent = value; }
}

// <link>: a style sheet one (`rel="stylesheet"`) is read from the package when it enters the document.
export class HTMLLinkElement extends HTMLElement {
  constructor() { super("link"); }

  // A style sheet link's CSSStyleSheet once its file is read, while it is in the document (cssom.js), else null.
  get sheet() { return sheetFor(this); }
}

export class HTMLImageElement extends HTMLElement {
  constructor() { super("img"); }

  // `new Image()` and `document.createElement('img')` hand out the runtime's host image (image.js), which is not in this
  // class hierarchy; `instanceof HTMLImageElement` is how engines tell an image from a canvas or a bitmap.
  static [Symbol.hasInstance](obj) {
    if (obj == null || typeof obj !== "object") return false;
    if (hostImages.has(obj)) return true;
    for (let p = Object.getPrototypeOf(obj); p; p = Object.getPrototypeOf(p)) {
      if (p === HTMLImageElement.prototype) return true;
    }
    return false;
  }
}

export class HTMLCanvasElement extends HTMLElement {
  constructor() { super("canvas"); }

  // `document.createElement('canvas')` / `new Canvas()` returns the native
  // `migo.createCanvas()` object, which is NOT in this class hierarchy. Engines
  // detect canvases via `resource instanceof HTMLCanvasElement` (e.g. PixiJS
  // CanvasSource.test → otherwise "Could not find a source type for resource").
  // Duck-type so a native migo canvas passes, while still accepting any real
  // prototype-chain instance (Symbol.hasInstance replaces the default check).
  static [Symbol.hasInstance](obj) {
    if (obj == null) return false;
    if (
      typeof obj.getContext === "function" &&
      typeof obj.width === "number" &&
      typeof obj.height === "number"
    ) {
      return true;
    }
    for (let p = Object.getPrototypeOf(obj); p; p = Object.getPrototypeOf(p)) {
      if (p === HTMLCanvasElement.prototype) return true;
    }
    return false;
  }
}

export class HTMLAudioElement extends HTMLElement {
  constructor() { super("audio"); }
}

// A media element this adapter cannot play. Sound is the Audio class's (audio.js, through the runtime's decoders); a
// <video> has no backing here, so it says so the way a browser says it about a format it lacks, instead of missing the
// methods: canPlayType answers "" for every type, a source fails with MEDIA_ERR_SRC_NOT_SUPPORTED, and play() rejects.
// PixiJS v8 asks a <video> what it can play while it sets up its loaders; with no canPlayType that rejection stopped
// its asset system, and the game it belonged to never left its loading screen.
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;
export class HTMLMediaElement extends HTMLElement {
  constructor(tag = "media") {
    super(tag);
    this._src = "";
    this.error = null;
    this.paused = true;
    this.ended = false;
    this.currentTime = 0;
    this.duration = NaN;
    this.muted = false;
    this.volume = 1;
    this.loop = false;
    this.autoplay = false;
    this.preload = "auto";
    this.crossOrigin = null;
  }

  get readyState() { return 0; } // HAVE_NOTHING
  get networkState() { return this._src ? 3 : 0; } // NETWORK_NO_SOURCE once a source was refused, else NETWORK_EMPTY
  get currentSrc() { return ""; }
  get src() { return this._src; }
  set src(value) {
    this._src = String(value);
    if (this._src) this._refuse();
  }

  canPlayType(_type) { return ""; }
  load() { if (this._src) this._refuse(); }
  pause() {}
  play() {
    return Promise.reject(new DOMException("this media element has no playback here", "NotSupportedError"));
  }

  // The source's failure, after the call that set it returns, as a browser's media element reports it.
  _refuse() {
    setTimeout(() => {
      this.error = { code: MEDIA_ERR_SRC_NOT_SUPPORTED, message: "no playback for this media element" };
      const event = { type: "error", target: this, currentTarget: this };
      if (typeof this.onerror === "function") this.onerror(event);
      this.dispatchEvent(event);
    }, 0);
  }
}
HTMLMediaElement.MEDIA_ERR_SRC_NOT_SUPPORTED = MEDIA_ERR_SRC_NOT_SUPPORTED;

export class HTMLVideoElement extends HTMLMediaElement {
  constructor() {
    super("video");
    this.videoWidth = 0;
    this.videoHeight = 0;
    this.playsInline = false;
    this.poster = "";
  }
}

// Pointer capture on every element, as engines call it on whatever they were handed (pointer.js).
for (const name of Object.keys(pointerCaptureMethods)) {
  Object.defineProperty(HTMLElement.prototype, name, { value: pointerCaptureMethods[name], writable: true, configurable: true });
}
