// document — minimal surface that engines initialise against.
// createElement(canvas|img|audio) returns a real host object via the wrappers;
// other tags return a plain HTMLElement. getElementById/querySelector return
// null unless asking for the global canvas (engines do `getElementById('GameCanvas')`).

import { CSSStyleDeclaration } from "./css-style.js";
import HTMLElement, { DocumentFragment, HTMLLinkElement, HTMLStyleElement, HTMLVideoElement, Node } from "./element.js";
import { Comment, Text } from "./character-data.js";
import Image from "./image.js";
import Canvas from "./canvas.js";
import { SVG_NAMESPACE, createSVGElement } from "./svg.js";
import Audio from "./audio.js";
import location from "./location.js";
import { documentBaseURI } from "./origin.js";
import EventTarget from "./event-target.js";
import { FontFaceSet } from "./font-face.js";
import { adopted, styleSheetList } from "./style-sheets.js";
import { byTagName, byClassName, byId, queryAll, queryFirst } from "./query.js";
import { theScreen } from "./screen.js";
import { HTMLFormElement, HTMLInputElement, HTMLTextAreaElement } from "./text-control.js";

const _docTarget = new EventTarget();

// The document's visibility state (Page Visibility): "visible" or "hidden". index.js sets it from the app's show and
// hide, before it fires `visibilitychange`.
let visibility = "visible";
export function setDocumentVisibility(state) {
  visibility = state === "hidden" ? "hidden" : "visible";
}

function requireDocument(value, member) {
  if (value !== document) throw new TypeError(`Failed to read the '${member}' property from 'Document': Illegal invocation`);
}

// Document and HTMLDocument (DOM, HTML): the interfaces of `document`, which is an HTMLDocument. Content reads their
// prototypes as well as the document itself: Ebitengine binds `Object.getOwnPropertyDescriptor(Document.prototype,
// "hidden").get` to the document while its package initialises, and its Go panicked through syscall/js where there was no
// Document. The page has the one document: a new one, which `new Document()` makes in a browser, is not supported here,
// and HTMLDocument, as in a browser, has no constructor.
export class Document extends Node {
  constructor() {
    throw new TypeError("Failed to construct 'Document': a document other than the page's is not supported here");
  }

  get hidden() {
    requireDocument(this, "hidden");
    return visibility === "hidden";
  }

  get visibilityState() {
    requireDocument(this, "visibilityState");
    return visibility;
  }

  // DOCUMENT_NODE.
  get nodeType() { return 9; }
  get nodeName() { return "#document"; }
}

export class HTMLDocument extends Document {
  constructor() {
    throw new TypeError("Illegal constructor");
  }
}

// The page's element tree: <html> holding <head> and <body>. Engines measure
// against it -- Phaser on iOS appends a 100vh probe to documentElement to read
// the viewport height -- so it is an element, not the window.
const head = new HTMLElement("head");
const body = new HTMLElement("body");

// The screen, handed to a canvas the page makes once its document is ready, can turn out to be a feature probe:
// PixiJS 8 checks for WebGL with a canvas of its own -- made through its DOM adapter, which sizes it, then a context
// with a stencil, then WEBGL_lose_context's loseContext() -- each time it sets up a renderer, and a game that sets one
// up once its page has loaded handed that probe the screen. Lost, the screen's WebGL 1 context was the screen's for
// life: the renderer's WebGL 2 one was refused, and its init never finished (measured on Migo with PixiJS 8.23). So
// when a WebGL context of the handed screen is lost through the extension in the same run of script that made it,
// with the screen not in the document -- a probe's way, never a display canvas's --, the runtime lets the context go
// (`_releaseLostContext`) and the screen gets back the size it was handed with. It is not handed out again: the
// canvases a page makes after a probe are not its display either (PixiJS 8 next makes a WebGL test context it keeps),
// so the screen is left for a page that draws on it by name, and a page's own canvas is shown by the composite.
function releaseScreenFromProbes(screen, doc) {
  if (screen._probeGuard || typeof screen.getContext !== "function") return;
  screen._probeGuard = true;
  const handed = { width: screen.width, height: screen.height, sized: !!screen._sizedByContent };
  const getContext = screen.getContext;
  screen.getContext = function (type, options) {
    const made = !this._context;
    const context = getContext.call(this, type, options);
    if (made && context && typeof context.getExtension === "function" && /^(webgl2?|experimental-webgl)$/.test(String(type))) {
      // Made in this run of script: a probe loses its context before anything else runs.
      let fresh = true;
      Promise.resolve().then(() => { fresh = false; });
      const getExtension = context.getExtension;
      let wrapped = null;
      context.getExtension = function (name) {
        const extension = getExtension.call(this, name);
        if (!extension || String(name).toLowerCase() !== "webgl_lose_context") return extension;
        if (!wrapped) {
          wrapped = {
            loseContext() {
              extension.loseContext();
              if (fresh && doc._mainCanvasRouted && screen._context === context && !doc.contains(screen)
                  && typeof screen._releaseLostContext === "function" && screen._releaseLostContext()) {
                if (screen.width !== handed.width) screen.width = handed.width;
                if (screen.height !== handed.height) screen.height = handed.height;
                screen._sizedByContent = handed.sized;
              }
            },
            restoreContext() { extension.restoreContext(); },
          };
        }
        return wrapped;
      };
    }
    return context;
  };
}

const documentElement = new HTMLElement("html");
documentElement.appendChild(head);
documentElement.appendChild(body);

const document = {
  // Starts "loading"; index.js walks it "loading" → "interactive" (fires
  // DOMContentLoaded) → "complete" (fires window `load`) on a deferred
  // macrotask, mirroring how a browser drives a `<script defer>` page. Browser
  // engines (Phaser, Egret, …) boot from those events, so they must fire.
  readyState: "loading",
  // The window the document belongs to: Paper.js reads a canvas's styles through
  // `canvas.ownerDocument.defaultView.getComputedStyle`, and threw on `paddingLeft` without it.
  get defaultView() { return globalThis; },
  onreadystatechange: null,
  documentElement,
  location,
  // The game's origin root (origin.js): what a relative asset path is resolved against.
  get baseURI() { return documentBaseURI(); },
  // The document's address: its location's (location.js), absolute, as a browser's is.
  get URL() { return location.href; },
  get documentURI() { return location.href; },
  // The document's FontFaceSet (font-face.js): PixiJS's web-font loader adds the faces it loads here.
  fonts: new FontFaceSet(),
  // The CSSOM (cssom.js): the document's style sheets, live, and the constructed sheets adopted after them.
  get styleSheets() { return styleSheetList; },
  get adoptedStyleSheets() { return adopted.get(); },
  set adoptedStyleSheets(value) { adopted.set(value); },
  ontouchstart: null,
  ontouchmove: null,
  ontouchend: null,
  ontouchcancel: null,
  style: new CSSStyleDeclaration(),

  head,
  body,
  // The element with focus; `canvas.focus()` sets it.
  activeElement: body,
  // The classic script being executed (element.js sets it while one runs), else null.
  currentScript: null,

  // Set true by index.js when the document becomes ready (just before DOMContentLoaded is dispatched); gates
  // display-canvas routing below so it only applies to canvases created while an engine boots, not to the
  // feature-detection canvases an engine makes while its script loads.
  _domReady: false,
  _mainCanvasRouted: false,

  createElement(tag) {
    const t = String(tag).toLowerCase();
    if (t === "canvas") {
      // Migo presents only the onscreen canvas (rid 1, exposed as
      // `globalThis.canvas`). Browser engines that create their own render
      // canvas via `document.createElement('canvas')` (e.g. Phaser) would
      // otherwise draw into an offscreen buffer that is never shown. So the
      // first canvas created once the document is ready (DOMContentLoaded and
      // later: Phaser boots on DOMContentLoaded, other engines in a `load`
      // handler), while the onscreen canvas is still unclaimed (no rendering
      // context), is treated as the engine's display canvas and backed by the
      // onscreen surface. Engines that instead reuse the global `canvas`
      // (Pixi/Cocos) claim it before this fires and are unaffected;
      // feature-detection canvases are created while the script loads, before
      // the document is ready. And a page that already has a canvas of its own
      // in its document has its display canvas: a canvas it makes later is a
      // probe or a buffer -- Defold's loader checks for WebGL with one once its
      // assets have arrived -- and handed the screen it would hold the screen's
      // context, so the composite (display.js) could never show the page's
      // canvas on it. And an onscreen canvas the page has sized itself
      // (`canvas.width = ...`, which the runtime records) is the page's
      // already: Kaplay, handed it as its `canvas`, sizes it and then makes its
      // font cache's canvas before it asks for a context -- handed the screen,
      // that 2D canvas left the engine none (`getContext('webgl')` was null).
      const screen = theScreen();
      if (this._domReady && !this._mainCanvasRouted
          && screen && !screen._context && !screen._sizedByContent
          && this.getElementsByTagName("canvas").length === 0) {
        this._mainCanvasRouted = true;
        releaseScreenFromProbes(screen, this);
        return screen;
      }
      return new Canvas();
    }
    if (t === "img" || t === "image") return new Image();
    if (t === "audio") return new Audio();
    if (t === "video") return new HTMLVideoElement();
    if (t === "style") return new HTMLStyleElement();
    if (t === "input") return new HTMLInputElement();
    if (t === "textarea") return new HTMLTextAreaElement();
    if (t === "form") return new HTMLFormElement();
    if (t === "link") return new HTMLLinkElement();
    return new HTMLElement(tag);
  },

  // SVG's namespace makes SVG elements (svg.js: their own case, their namespace, the text measuring lottie-web reads
  // its fonts with); any other namespace an element as createElement makes it.
  createElementNS(ns, tag) { return ns === SVG_NAMESPACE ? createSVGElement(tag) : this.createElement(tag); },

  // A game owns the whole window: it has focus while it is visible. p5.js calls this while it loads.
  hasFocus() { return this.visibilityState === "visible"; },

  // Node.contains: the document is a node, and contains itself and everything in its tree. winit (the window layer of
  // Bevy and every Rust game engine on the web) sizes its canvas only when `document.contains(canvas)`, and the call
  // threw through the WebAssembly that made it.
  contains(node) {
    if (node === null || node === undefined) return false;
    return node === this || documentElement === node || documentElement.contains(node);
  },

  createTextNode(text) { return new Text(text); },
  createComment(data) { return new Comment(data); },

  createDocumentFragment() { return new DocumentFragment(); },

  getElementById(id) {
    // Engines often request the on-screen canvas by id. The global canvas is
    // exposed by index.js as both `globalThis.canvas` and bound to a
    // well-known id on first creation.
    const screen = theScreen();
    if (screen && (screen.id === id || id === "GameCanvas")) {
      return screen;
    }
    return byId(documentElement, id);
  },

  // Lookups walk the tree under <html> (query.js): what an engine appended to <head> or <body> can be found again.
  getElementsByTagName(tag) { return byTagName(documentElement, tag); },
  getElementsByName(name) { return queryAll(documentElement, `[name="${String(name).replace(/"/g, "")}"]`); },
  getElementsByClassName(names) { return byClassName(documentElement, names); },
  querySelector(selector) { return queryFirst(documentElement, selector); },
  querySelectorAll(selector) { return queryAll(documentElement, selector); },

  addEventListener(type, listener) { _docTarget.addEventListener(type, listener); },
  removeEventListener(type, listener) { _docTarget.removeEventListener(type, listener); },
  dispatchEvent(event) { return _docTarget.dispatchEvent(event); },
};

// An HTMLDocument, as the page's document is. Its own members above are the ones this adapter keeps per document.
Object.setPrototypeOf(document, HTMLDocument.prototype);

export default document;
