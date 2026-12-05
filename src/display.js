import { deliverResizeObservations, setRenderingUpdate } from "./resize-observer.js";
import { updateIntersectionObservations, setIntersectionRenderingUpdate } from "./intersection-observer.js";
import { reportException } from "./report.js";
import { boxOf, isCanvas } from "./layout.js";
import { theScreen } from "./screen.js";
import { cascadedValue } from "./style-sheets.js";

// What the window shows: the canvases in the document.
//
// A page shows every canvas it put in its document, laid out by CSS. Migo shows one canvas, the screen -- the first
// `migo.createCanvas()`, published as `globalThis.canvas` (and held by screen.js, since the page may replace the global). document.js hands the screen to the first canvas an engine
// makes once the document is ready, and that canvas then draws straight into what the window shows (Phaser makes its
// canvas at DOMContentLoaded). An engine that makes its canvas earlier cannot be handed the screen: PixiJS v8 makes
// and initialises its renderer's canvas while its script loads -- WebGL context and all, before DOMContentLoaded --
// and then appends it to <body>. That canvas is offscreen, and the game drew into a buffer nothing showed.
//
// So at the end of every animation frame, when the document holds canvases and the screen is not one of them, the
// screen shows what the document's canvases show: each one, in document order, drawn into its CSS box (`boxOf`),
// through the screen's 2D context. A WebGL canvas is copied on the GPU for that (the runtime's drawImage copies an
// offscreen WebGL canvas's drawing buffer with a blit and keeps the copy until the context draws again), so the cost
// is a blit and a textured draw per frame, not a readback. A page whose canvas is the screen -- the canvas Phaser
// was handed, or an engine using `globalThis.canvas` -- composites nothing: the screen is already what it shows.
//
// "The end of every animation frame" is the end of the frame's `requestAnimationFrame` callbacks, which is where a
// browser composites. This module therefore runs a page's frame callbacks itself: one host frame request per frame,
// every callback registered for that frame called with its timestamp, in order, a callback registered during the
// frame running in the next one (as the HTML specification's "run the animation frame callbacks" takes the list at
// the start), then the composite.
//
// A frame is also asked for after a timer's callback, when the document has canvases the screen shows by compositing:
// a timer's callback is a task, and the HTML event loop gives the page a rendering update after its tasks. Games that
// run their loop on setInterval and never ask for a frame -- jakesgordon's Breakout and Pong, and their era -- drew
// into a document canvas that was never composited, and the screen stayed black. A page whose screen is its own canvas,
// or that has none in its document, asks for nothing more.

export { boxOf };


// Each from the cascade of the element's style attribute and the page's style sheets (style-sheets.js).
function hidden(node) {
  if (!node || typeof node !== "object" || node.nodeType === 3) return false;
  const opacity = cascadedValue(node, "opacity");
  return cascadedValue(node, "display") === "none" || cascadedValue(node, "visibility") === "hidden"
    || opacity === "0" || opacity === 0;
}

/// The canvases `root` shows, in document order: every canvas under it, leaving out a subtree that is not displayed
/// (`display: none` on it or an ancestor) and a canvas that is not visible.
export function shownCanvases(root) {
  const shown = [];
  const visit = (node, depth) => {
    if (!node || depth > 64 || hidden(node)) return;
    if (isCanvas(node)) {
      shown.push(node);
      return;
    }
    const children = node.children;
    if (children && typeof children.length === "number") {
      for (let i = 0; i < children.length; i++) visit(children[i], depth + 1);
    }
  };
  visit(root, 0);
  return shown;
}

// A colour as the screen's context reads it, or null for one it does not parse or one with no alpha: the colour is
// assigned over two different colours, and an unparsed one leaves each as it was.
function paintable(ctx, value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  ctx.fillStyle = "#000000";
  ctx.fillStyle = value;
  const first = ctx.fillStyle;
  ctx.fillStyle = "#ffffff";
  ctx.fillStyle = value;
  if (ctx.fillStyle !== first) return null;
  return /^rgba\(.*,\s*0(?:\.0*)?\)$/.test(first) ? null : first;
}

/// What CSS paints behind everything (Backgrounds 3, "the canvas background"): the root element's background, or --
/// when it has none -- the body's, propagated to the viewport.
function rootBackground(ctx, document) {
  const colour = (element) => element ? paintable(ctx, cascadedValue(element, "backgroundColor")) : null;
  return colour(document.documentElement) || colour(document.body);
}

function opacityOf(canvas) {
  const value = cascadedValue(canvas, "opacity");
  if (value === undefined || value === null || value === "") return 1;
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
}


/// Install the frame-callback runner and the composite. `win` is the global the page sees; `document` the adapter's.
export function installDisplay(win, document) {
  const hostRequest = win.requestAnimationFrame;
  const hostCancel = win.cancelAnimationFrame;
  if (typeof hostRequest !== "function") return null;

  let callbacks = new Map();
  // The frame's own list while its callbacks run: one cancelled by an earlier callback of the same frame is not called.
  let running = null;
  let nextId = 1;
  let pending = null;
  let screenContext = null;
  // Whether the document's canvases are what the screen shows -- learnt by each composite, and rechecked at most every
  // quarter second while it is not (a canvas appended later is found), so a timer does not walk the tree each time.
  let compositing = null;
  let checkedAt = 0;

  const composite = () => {
    const screen = theScreen();
    if (!screen || !document.documentElement) return;
    const shown = shownCanvases(document.documentElement);
    compositing = shown.length > 0 && !shown.includes(screen);
    checkedAt = Date.now();
    if (!compositing) return;
    if (!screenContext) {
      // The screen is the page's only if nothing claimed it; one an engine draws into with WebGL is its own.
      if (screen._context && screen._contextKind !== "2d") return;
      screenContext = screen.getContext("2d");
      if (!screenContext) return;
      document._mainCanvasRouted = true;
    }
    const ctx = screenContext;
    const innerWidth = win.innerWidth || screen.width;
    const innerHeight = win.innerHeight || screen.height;
    const sx = screen.width / innerWidth;
    const sy = screen.height / innerHeight;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.clearRect(0, 0, screen.width, screen.height);
    const background = rootBackground(ctx, document);
    if (background) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, screen.width, screen.height);
    }
    for (const canvas of shown) {
      if (canvas.width === 0 || canvas.height === 0) continue;
      const box = boxOf(canvas, innerWidth, innerHeight);
      if (!(box.width > 0 && box.height > 0)) continue;
      ctx.globalAlpha = opacityOf(canvas);
      ctx.drawImage(canvas, 0, 0, canvas.width, canvas.height, box.left * sx, box.top * sy, box.width * sx, box.height * sy);
    }
    ctx.globalAlpha = 1;
  };

  const runFrame = (time) => {
    pending = null;
    const due = callbacks;
    callbacks = new Map();
    running = due;
    for (const callback of due.values()) {
      try {
        callback(time);
      } catch (error) {
        reportException(error);
      }
    }
    running = null;
    // The resize step comes after the frame's callbacks and before it is painted (resize-observer.js).
    deliverResizeObservations();
    // Then whether observed elements are in the viewport (intersection-observer.js).
    updateIntersectionObservations(time);
    try {
      composite();
    } catch (error) {
      reportException(error);
    }
  };

  // A frame with no callbacks of its own, for a resize observation to be checked in.
  const requestRenderingUpdate = () => {
    if (pending === null) pending = hostRequest.call(win, runFrame);
  };
  setRenderingUpdate(requestRenderingUpdate);
  setIntersectionRenderingUpdate(requestRenderingUpdate);

  const composited = () => {
    if (compositing === null || (!compositing && Date.now() - checkedAt >= 250)) {
      const screen = theScreen();
      const shown = screen && document.documentElement ? shownCanvases(document.documentElement) : [];
      compositing = shown.length > 0 && !shown.includes(screen);
      checkedAt = Date.now();
    }
    return compositing;
  };
  // A timer's callback, then the rendering update the task gives the page when it has canvases to composite.
  const afterTask = (callback) => function timerTask(...args) {
    try {
      return callback.apply(this, args);
    } finally {
      if (composited()) requestRenderingUpdate();
    }
  };
  for (const name of ["setTimeout", "setInterval"]) {
    const host = win[name];
    if (typeof host !== "function") continue;
    win[name] = {
      [name](handler, ...rest) {
        return host.call(win, typeof handler === "function" ? afterTask(handler) : handler, ...rest);
      },
    }[name];
  }

  win.requestAnimationFrame = function requestAnimationFrame(callback) {
    if (typeof callback !== "function") {
      throw new TypeError("Failed to execute 'requestAnimationFrame' on 'Window': parameter 1 is not of type 'Function'.");
    }
    const id = nextId++;
    callbacks.set(id, callback);
    if (pending === null) pending = hostRequest.call(win, runFrame);
    return id;
  };
  win.cancelAnimationFrame = function cancelAnimationFrame(id) {
    callbacks.delete(id);
    if (running !== null) running.delete(id);
    if (callbacks.size === 0 && pending !== null && typeof hostCancel === "function") {
      hostCancel.call(win, pending);
      pending = null;
    }
  };
  return { composite };
}
