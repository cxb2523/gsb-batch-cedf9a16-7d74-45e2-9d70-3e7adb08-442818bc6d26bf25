// Canvas — engines either call `document.createElement('canvas')` or
// `new Canvas()`. Both must return a host canvas (with getContext, width,
// height, toDataURL). migo.createCanvas() already does that, so we just
// expose a constructor wrapper for the `new Canvas()` form.

import { installPointerCapture } from "./pointer.js";
import { ClassList } from "./class-list.js";
import { styleDeclaration } from "./css-style.js";
import { childNodeMembers, insertAdjacentMembers, parentNodeMembers, treeAccessors } from "./element.js";
import { boxOf } from "./layout.js";
import { blurElement, moveFocus } from "./focus.js";
import { datasetOf } from "./dataset.js";
import { theScreen } from "./screen.js";
import { cascadedValue, styleSheetsChanged } from "./style-sheets.js";

export default function Canvas() {
  if (typeof migo.createCanvas !== "function") {
    throw new Error("[migo-web-adapter] migo.createCanvas is not available");
  }
  const c = migo.createCanvas();
  // Engines may want addEventListener on the canvas (touch input). Forward
  // those to the global touch event source set up by index.js.
  if (typeof c.addEventListener !== "function") {
    c.addEventListener = () => {};
    c.removeEventListener = () => {};
    c.dispatchEvent = () => {};
  }
  // Pointer capture is bookkeeping here (every event goes to the one canvas) but engines call it.
  installPointerCapture(c);
  installElementMembers(c);
  // The runtime's canvas has a plain object for a style (Phaser's scale manager writes margins to it); make it a
  // CSSStyleDeclaration holding the same, so setProperty and cssText work on a canvas as on any element.
  try {
    c.style = styleDeclaration(c.style);
  } catch (_) {
    // a style the runtime made read-only stays as it is
  }
  return c;
}

// What a browser's <canvas> has and the runtime's host canvas does not, defined only where missing. Engines call these
// without feature detection because a DOM element always has them: Babylon.js's pointer-down handler ends with
// `canvas.focus()`, and the TypeError it threw there stopped every pointer observable of a Babylon scene. Things Migo
// cannot do (pointer lock, fullscreen) are left absent so `'requestPointerLock' in canvas` stays honest.
// The id, class and style attributes are the canvas's `id`, `className` and `style`, as an element's are. The runtime's
// canvas sizes itself by width and height and keeps any other attribute as a string of its own, so a canvas made from
// markup -- `<canvas id="game" class="full">` through innerHTML or insertAdjacentHTML -- had no id to be found by and no
// class for a selector or a style sheet to match. What the runtime keeps is kept too, for getAttribute.
function reflectAttributes(c) {
  const set = c.setAttribute;
  const get = c.getAttribute;
  const remove = c.removeAttribute;
  if (typeof set !== "function" || typeof get !== "function") return;
  Object.defineProperty(c, "setAttribute", {
    configurable: true,
    writable: true,
    value(name, value) {
      const key = String(name).toLowerCase();
      const text = String(value);
      if (key === "id") this.id = text;
      else if (key === "class") this.className = text;
      else if (key === "style" && this.style && "cssText" in this.style) this.style.cssText = text;
      set.call(this, name, value);
      styleSheetsChanged();
    },
  });
  Object.defineProperty(c, "getAttribute", {
    configurable: true,
    writable: true,
    value(name) {
      const key = String(name).toLowerCase();
      if (key === "id" && this.id) return String(this.id);
      if (key === "class" && this.className) return String(this.className);
      if (key === "style" && this.style && this.style.cssText) return this.style.cssText;
      return get.call(this, name);
    },
  });
  if (typeof remove === "function") {
    Object.defineProperty(c, "removeAttribute", {
      configurable: true,
      writable: true,
      value(name) {
        const key = String(name).toLowerCase();
        if (key === "id") this.id = "";
        else if (key === "class") this.className = "";
        else if (key === "style" && this.style && "cssText" in this.style) this.style.cssText = "";
        remove.call(this, name);
        styleSheetsChanged();
      },
    });
  }
}

function installElementMembers(c) {
  const define = (name, descriptor) => {
    if (!(name in c)) Object.defineProperty(c, name, { configurable: true, ...descriptor });
  };
  define("nodeType", { value: 1, writable: true });
  // What `Object.prototype.toString` calls it: Two.js takes a canvas as a texture's image only when it is an
  // "[object HTMLCanvasElement]", and drew its sprites black.
  define(Symbol.toStringTag, { value: "HTMLCanvasElement" });
  define("tagName", { value: "CANVAS", writable: true });
  define("nodeName", { value: "CANVAS", writable: true });
  define("tabIndex", { value: -1, writable: true });
  define("offsetLeft", { value: 0, writable: true });
  define("offsetTop", { value: 0, writable: true });
  define("offsetParent", { value: null, writable: true });
  define("ownerDocument", { get() { return globalThis.document; } });
  define("parentElement", { get() { return this.parentNode || null; } });
  define("isConnected", {
    get() {
      const root = globalThis.document;
      for (let node = this.parentNode; node; node = node.parentNode) {
        if (node === root || node === root.body || node === root.documentElement) return true;
      }
      return false;
    },
  });
  define("getRootNode", {
    value() {
      let node = this;
      while (node.parentNode) node = node.parentNode;
      return node;
    },
    writable: true,
  });
  define("dataset", { get() { return this._dataset || (this._dataset = datasetOf(this)); } });
  define("className", { value: "", writable: true });
  define("classList", { get() { return this._classList || (this._classList = new ClassList(this)); } });
  define("contains", { value(other) { return other === this; }, writable: true });
  for (const [name, value] of Object.entries({ ...insertAdjacentMembers, ...parentNodeMembers, ...childNodeMembers })) {
    define(name, { value, writable: true });
  }
  for (const [name, descriptor] of Object.entries(treeAccessors)) define(name, descriptor);
  define("hasAttribute", { value(name) { return typeof this.getAttribute === "function" && this.getAttribute(name) != null; }, writable: true });
  reflectAttributes(c);
  // Its layout: the CSS box a browser lays it out in, not its drawing buffer. The runtime's getters answered the buffer's
  // size, which a page that sizes its buffer from its box then multiplies by devicePixelRatio -- a Unity WebGL build
  // does each frame (its canvas's getBoundingClientRect() times the ratio), and on a phone at a ratio of 3 the buffer
  // grew threefold a frame until the runtime refused it. And the box is what pointer positions are mapped through: an
  // engine that draws at a resolution of its own (Pixi's autoDensity: a buffer of the CSS size times the resolution)
  // divides by box / buffer, which the buffer's size made 1. The box is the canvas's `style` size as the composite lays
  // it out (layout.js) when it has one; the screen without one fills the window, as Migo shows it; any other canvas is
  // its intrinsic size, its buffer's in CSS pixels.
  const box = (canvas) => {
    const innerWidth = +globalThis.innerWidth || canvas.width;
    const innerHeight = +globalThis.innerHeight || canvas.height;
    const styled = cascadedValue(canvas, "width") !== "" || cascadedValue(canvas, "height") !== "";
    if (!styled && canvas === theScreen()) return { left: 0, top: 0, width: innerWidth, height: innerHeight };
    return boxOf(canvas, innerWidth, innerHeight);
  };
  const layout = (name, descriptor) => Object.defineProperty(c, name, { configurable: true, ...descriptor });
  layout("clientWidth", { get() { return Math.round(box(this).width); } });
  layout("clientHeight", { get() { return Math.round(box(this).height); } });
  layout("offsetWidth", { get() { return Math.round(box(this).width); } });
  layout("offsetHeight", { get() { return Math.round(box(this).height); } });
  layout("getBoundingClientRect", {
    value() {
      const { left, top, width, height } = box(this);
      return { x: left, y: top, left, top, right: left + width, bottom: top + height, width, height, toJSON() { return { ...this }; } };
    },
    writable: true,
  });
  define("focus", { value() { moveFocus(this); }, writable: true });
  define("blur", { value() { blurElement(this); }, writable: true });
}
