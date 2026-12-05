// migo-web-adapter entry point. Layers a browser-style BOM/DOM surface on top of
// the migo runtime so that engines built for browser-like environments
// (Cocos Creator, Egret, Laya, Pixi, raw WebGL) can run unchanged.
//
// Usage (game side, before the engine boots):
//
//   import "@minigame-labs/migo-web-adapter";          // ESM
//   // or, in CommonJS / require-style:
//   require("@minigame-labs/migo-web-adapter");
//
// One-shot: idempotent on re-entry.

import * as bom from "./bom.js";
import { getComputedStyle } from "./computed-style.js";
import navigator from "./navigator.js";
import location from "./location.js";
import document, { Document, HTMLDocument, setDocumentVisibility } from "./document.js";
import HTMLElement, { Node, Element, DocumentFragment, HTMLImageElement, HTMLCanvasElement,
                       HTMLAudioElement, HTMLMediaElement, HTMLVideoElement, HTMLStyleElement, HTMLLinkElement } from "./element.js";
import { SVGElement, SVGTextContentElement } from "./svg.js";
import { CharacterData, Comment, Text } from "./character-data.js";
import { HTMLFormElement, HTMLInputElement, HTMLTextAreaElement } from "./text-control.js";
import EventTarget from "./event-target.js";
import { Event, TouchEvent, MouseEvent, PointerEvent, WheelEvent, KeyboardEvent, CompositionEvent, DeviceMotionEvent, ProgressEvent, CustomEvent, ErrorEvent, FocusEvent, InputEvent, SubmitEvent, keyCharCode } from "./events.js";
import { MessageChannel, MessagePort, MessageEvent } from "./message-channel.js";
import { OffscreenCanvas } from "./offscreen-canvas.js";
import { GamepadEvent, connectGamepadEvents } from "./gamepad.js";
import { PromiseRejectionEvent, connectUnhandledRejections } from "./promise-rejection.js";
import { reportException } from "./report.js";
import Image from "./image.js";
import Canvas from "./canvas.js";
import Audio from "./audio.js";
import localStorage from "./local-storage.js";
import XMLHttpRequest from "./xhr.js";
import WebSocket from "./websocket.js";
import FileReader from "./file-reader.js";
import Intl from "./intl.js";
import DOMException from "./dom-exception.js";
import { DOMParser, XMLSerializer } from "./dom-parser.js";
import { ScreenOrientation } from "./screen-orientation.js";
import { Window, adoptWindowPrototype } from "./window.js";
import { ResizeObserver, ResizeObserverEntry, ResizeObserverSize, requestResizeCheck } from "./resize-observer.js";
import { IntersectionObserver, IntersectionObserverEntry, requestIntersectionCheck } from "./intersection-observer.js";
import { MutationObserver, MutationRecord } from "./mutation-observer.js";
import {
  createIndexedDB, fileStorage, IDBFactory, IDBDatabase, IDBTransaction, IDBObjectStore, IDBIndex, IDBCursor,
  IDBCursorWithValue, IDBKeyRange, IDBRequest, IDBOpenDBRequest, IDBVersionChangeEvent, DOMStringList,
} from "./idb/api.js";
import { atob, btoa } from "./base64.js";
import { TextEncoder, TextDecoder } from "./text-codec.js";
import { Blob, File } from "./blob.js";
import { FormData } from "./form-data.js";
import { AbortController, AbortSignal } from "./abort.js";
import { Headers, Request, Response, fetch } from "./fetch.js";
import Worker, { settlePlatformNames } from "./worker.js";
import { FontFace, FontFaceSet, FontFaceSetLoadEvent } from "./font-face.js";
import { ReadableStream, ReadableStreamDefaultReader, WritableStream, WritableStreamDefaultWriter, TransformStream } from "./streams.js";
import { CompressionStream, DecompressionStream } from "./compression.js";
import { MediaQueryList, createMatchMedia } from "./match-media.js";
import { installDisplay, shownCanvases, boxOf } from "./display.js";
import { installObjectURLs } from "./blob-url.js";
import { installAudioWorklet } from "./audio-worklet.js";
import { installCrypto } from "./crypto.js";
import { CSSStyleDeclaration } from "./css-style.js";
import { CSSFontFaceRule, CSSGroupingRule, CSSMediaRule, CSSRule, CSSRuleList, CSSStyleRule, CSSStyleSheet, MediaList, StyleSheet, StyleSheetList } from "./cssom.js";
import { wrapCreateImageBitmap } from "./image.js";
import { Touch, touchList } from "./touch.js";
import { createPointerBridge, installPointerCapture, pointerCaptureMethods } from "./pointer.js";
import { setScreen } from "./screen.js";

if (!globalThis.__migoWebAdapterInjected) {
  globalThis.__migoWebAdapterInjected = true;

  // 1. Global on-screen canvas. Engines do `document.getElementById('GameCanvas')`
  //    or grab `window.canvas`. Create once, reuse. The adapter itself reaches it through screen.js: the global is
  //    the page's to replace.
  const canvas = new Canvas();
  canvas.id = "GameCanvas";
  setScreen(canvas);
  globalThis.canvas = canvas;

  // 2. Forward host touch events to the canvas + document + window.
  //    Browsers fire touch events on the target element AND they bubble to
  //    document AND window, so games listen on any of the three. Migo's
  //    globalThis has no native EventTarget, so back `window` with our own.
  const _winTarget = new EventTarget();

  // Dispatch a real (cancelable) Event to canvas + document + window + the
  // `on<type>` sinks engines sometimes set directly. Returns whether a listener
  // called preventDefault() -- real Event objects are required so that call
  // works at all (the previous plain-object spread had no preventDefault, so a
  // touchstart handler calling it threw and was swallowed).
  // What the window shows at (x, y), in CSS pixels, which is where a browser sends an event: the screen when it is the
  // page's own canvas or the page has none; otherwise -- the screen showing the document's canvases by compositing them
  // (display.js) -- the topmost of those canvases whose box holds the point, in the boxes the composite draws them in,
  // and <body> where none does. Godot listens on its own <canvas id="canvas"> and nowhere else: sent to the screen,
  // every tap missed it and its Start button never started anything.
  const _elementAt = (x, y) => {
    const root = document.documentElement;
    if (!root) return canvas;
    const shown = shownCanvases(root);
    if (shown.length === 0 || shown.includes(canvas)) return canvas;
    if (typeof x === "number" && typeof y === "number") {
      const innerWidth = globalThis.innerWidth || canvas.width;
      const innerHeight = globalThis.innerHeight || canvas.height;
      for (let i = shown.length - 1; i >= 0; i--) {
        const candidate = shown[i];
        if (!(candidate.width > 0 && candidate.height > 0)) continue;
        const box = boxOf(candidate, innerWidth, innerHeight);
        if (x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height) return candidate;
      }
    }
    return document.body || canvas;
  };
  // A touch's events go to the element it began on, as do a touch pointer's (it is captured implicitly); each mouse
  // event goes to the element under it. Keyed "t<identifier>" for touches, "p<pointerId>" for touch pointers.
  const _contactTargets = new Map();

  const _emit = (ev, target = canvas) => {
    ev.target = target;
    target.dispatchEvent && target.dispatchEvent(ev);
    // Bubbling, as a browser does: the target's ancestors -- or, for a screen
    // no one attached, <body> and <html>, where the page's hit test lands --
    // then document and window.
    const first = target === canvas ? canvas.parentNode || document.body : target.parentNode;
    for (let node = first; node; node = node.parentNode) {
      node.dispatchEvent(ev);
    }
    document.dispatchEvent(ev);
    _winTarget.dispatchEvent(ev);
    const sink = document["on" + ev.type];
    if (typeof sink === "function") try { sink(ev); } catch {}
    const wsink = globalThis["on" + ev.type];
    if (typeof wsink === "function") try { wsink(ev); } catch {}
    return ev.defaultPrevented;
  };

  // Pointer events for every contact, ahead of the touch or mouse events of the same contact (pointer.js).
  installPointerCapture(canvas);
  const _pointerTarget = (ev) => {
    if (ev.pointerType !== "touch") return _elementAt(ev.clientX, ev.clientY);
    const key = "p" + ev.pointerId;
    let target = _contactTargets.get(key);
    if (target === undefined) {
      target = _elementAt(ev.clientX, ev.clientY);
      _contactTargets.set(key, target);
    }
    if (ev.type === "pointerleave" || ev.type === "pointercancel") _contactTargets.delete(key);
    return target;
  };
  const _pointers = createPointerBridge((ev) => _emit(ev, _pointerTarget(ev)), canvas);

  // ---- Touch -> DOM touch events, and the mouse events that go with them. ----
  // A desktop host reports a click twice: as the mouse it is and as one finger (the mini-game platforms' rule, so
  // content written for touch can be played with a mouse). A page is shown what a touch-screen browser shows it: the
  // touch events, then the compatibility mouse events of the same contact -- none of them when the touchstart was
  // cancelled, which is how a game that handles the touch says it must not get the mouse as well. The two reports are
  // separate host commands, each run in a turn of its own and in the host's order, so the order they arrive in decides
  // nothing; they are paired by contact instead -- a mouse press and a touchstart at the same point:
  //
  //  - A first mouse press waits for its touch. The touch decides: cancelled, the press's mousedown, moves, mouseup and
  //    click are dropped; not, they are dispatched after it. A host that does not report clicks as touches (no touch
  //    within PAIRING_WAIT_MS) has the press dispatched as it is, and its later presses at once.
  //  - A mouse press made while its touch is already down (a host that reports the finger first) follows that touch.
  //  - Once a press's mousedown has been dispatched, its mouseup and click are too: a page never sees a button go down
  //    that does not come up. (With the decision taken from the touchstart alone, a mousedown that arrived before its
  //    touchstart went out undecided and the mouseup after it was dropped: Unity, which cancels the touchstart and
  //    listens for mouseup on the window, was left with its button held.)
  //
  // A pointerdown that is cancelled stops its press's mousedown, moves and mouseup too, but not its click (UI Events,
  // "Mouse events and pointer events").
  const PAIRING_WAIT_MS = 100;
  const SAME_POINT = 1; // CSS px: the two reports of one click carry the same point
  const _near = (a, x, y) => Math.abs(a.x - x) <= SAME_POINT && Math.abs(a.y - y) <= SAME_POINT;
  let _hostPairs = null; // null: not yet known; true: this host's clicks come with a touch; false: they do not
  let _press = null; // the mouse press whose buttons are down
  let _undecided = null; // the latest press still waiting for its touch (it may already have been released)
  let _touchDown = null; // the latest touch contact still down: { x, y, cancelled, paired }
  // One click is one pointer, as a browser makes it: the stream that reports it first gives its pointer events and the
  // other's are not made. The touch contacts whose mouse press already made pointer events (a host that reports the
  // mouse first -- the desktop hosts), by identifier; a press whose touch already made them carries `touchPointers`.
  // Pixi and Babylon, which listen to pointer events only, saw two pointerdowns for every click on such a host.
  const _mousePointered = new Set();

  const _decide = (press, decision) => {
    if (press.decision !== undefined) return;
    press.decision = decision;
    clearTimeout(press.timer);
    if (_undecided === press) _undecided = null;
    // After the touch events of this turn: a host that reports a whole tap at once has its touchend here too.
    queueMicrotask(() => { for (const item of press.held.splice(0)) _deliverMouse(item); });
  };
  const _deliverMouse = (item) => {
    const { type, src, extra, press } = item;
    if (press && press.decision === "suppressed") return;
    if (!(press && press.pointerPrevented && type !== "click")) {
      const ev = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: src.x,
        clientY: src.y,
        button: src.button,
        buttons: press && press.buttons.size > 0 && type !== "mouseup" ? 1 : 0,
        ...extra,
      });
      ev.timeStamp = src.timeStamp;
      _emit(ev, _elementAt(src.x, src.y));
    }
    if (type === "mouseup") {
      // DOM fires `click` after `mouseup`, as part of the same press.
      const click = new MouseEvent("click", {
        bubbles: true, cancelable: true, clientX: src.x, clientY: src.y, button: src.button,
      });
      click.timeStamp = src.timeStamp;
      _emit(click, _elementAt(src.x, src.y));
    }
  };

  const _forwardTouch = (type) => (e) => {
    const sources = e.changedTouches || e.touches;
    if (type === "touchstart" && sources) {
      for (let i = 0; i < sources.length; i++) {
        _contactTargets.set("t" + sources[i].identifier, _elementAt(sources[i].clientX, sources[i].clientY));
      }
    }
    const targetOf = (source) => _contactTargets.get("t" + source.identifier) || canvas;
    const changed = touchList(targetOf, sources);
    if (type === "touchstart" && changed.length > 0) {
      // The mouse press this finger reports again, if it already made its pointer events.
      const first = changed[0];
      const press = _undecided || _press;
      if (press && !press.touchPointers && _near(press, first.clientX, first.clientY)) _mousePointered.add(first.identifier);
    }
    // A cancelled pointerdown stops this contact's compatibility mouse events, like a cancelled touchstart.
    const own = Array.prototype.filter.call(changed, (t) => !_mousePointered.has(t.identifier));
    const pointerPrevented = _pointers.touch(type, own, e.timeStamp);
    const touches = touchList(targetOf, e.touches);
    const ev = new TouchEvent(type, {
      bubbles: true,
      cancelable: true,
      touches,
      // Every point is on the one canvas the app owns, so each one is also a target touch.
      targetTouches: touches,
      changedTouches: changed,
    });
    ev.timeStamp = e.timeStamp;
    const prevented = _emit(ev, changed.length > 0 ? changed[0].target : canvas);
    if (type === "touchend" || type === "touchcancel") {
      for (let i = 0; i < changed.length; i++) {
        _contactTargets.delete("t" + changed[i].identifier);
        _mousePointered.delete(changed[i].identifier);
      }
      if (!e.touches || e.touches.length === 0) _touchDown = null;
    }
    if (type === "touchstart" && changed.length > 0) {
      const point = { x: changed[0].clientX, y: changed[0].clientY };
      _touchDown = { ...point, cancelled: !!(prevented || pointerPrevented), paired: false };
      const press = _undecided;
      if (press && _near(press, point.x, point.y)) {
        _touchDown.paired = true;
        _hostPairs = true;
        _decide(press, _touchDown.cancelled ? "suppressed" : "compat");
      } else if (_press && _press.decision === "mouse" && _near(_press, point.x, point.y)) {
        // The touch came after the press had gone out as a mouse: this host does pair. The press stays a mouse press.
        _touchDown.paired = true;
        _hostPairs = true;
      }
    }
  };
  if (typeof migo.onTouchStart === "function") migo.onTouchStart(_forwardTouch("touchstart"));
  if (typeof migo.onTouchMove === "function") migo.onTouchMove(_forwardTouch("touchmove"));
  if (typeof migo.onTouchEnd === "function") migo.onTouchEnd(_forwardTouch("touchend"));
  if (typeof migo.onTouchCancel === "function") migo.onTouchCancel(_forwardTouch("touchcancel"));

  // ---- Mouse -> DOM mouse events (pointer events first, synchronously; pointer.js). ----
  const _forwardMouse = (type, extra) => (e) => {
    // A press its finger reported first has that finger's pointer events already; it makes none of its own.
    const pairedFirst = type === "mousedown" && !_press && _touchDown && !_touchDown.paired && _near(_touchDown, e.x, e.y);
    const skipPointers = pairedFirst || (_press && _press.touchPointers && type !== "mousedown");
    const pointerPrevented = skipPointers ? false : _pointers.mouse(type, e);
    if (type === "mousedown" && !_press) {
      // A press that never got its touch had none: it goes as a mouse before this one.
      if (_undecided) _decide(_undecided, "mouse");
      const press = { x: e.x, y: e.y, buttons: new Set(), pointerPrevented, touchPointers: pairedFirst, decision: undefined, held: [], timer: 0 };
      _press = press;
      if (_touchDown && !_touchDown.paired && _near(_touchDown, e.x, e.y)) {
        // The finger came first.
        _touchDown.paired = true;
        _hostPairs = true;
        press.decision = _touchDown.cancelled ? "suppressed" : "compat";
      } else if (_hostPairs === false) {
        press.decision = "mouse";
      } else {
        _undecided = press;
        // The latest observation wins: a press with no touch says this host does not pair, a touch that comes for a
        // press already sent as a mouse says it does.
        press.timer = setTimeout(() => {
          _hostPairs = false;
          _decide(press, "mouse");
        }, PAIRING_WAIT_MS);
      }
    }
    const press = _press;
    if (press && type === "mousedown") press.buttons.add(e.button);
    if (press && type === "mouseup") {
      press.buttons.delete(e.button);
      if (press.buttons.size === 0) _press = null;
    }
    const item = { type, src: e, extra: extra && extra(e), press };
    // A move with no button down belongs to no press, but keeps its place behind a press still waiting.
    const waiting = press ? press.decision === undefined ? press : null : _undecided;
    if (waiting) {
      waiting.held.push(press ? item : { ...item, press: null });
      return;
    }
    // After the touch events of this turn (the touch of a host that reports both at once is drained on a microtask).
    Promise.resolve().then().then(() => _deliverMouse(item));
  };
  if (typeof migo.onMouseDown === "function") migo.onMouseDown(_forwardMouse("mousedown"));
  if (typeof migo.onMouseMove === "function") migo.onMouseMove(_forwardMouse("mousemove", (e) => ({ movementX: e.movementX, movementY: e.movementY })));
  if (typeof migo.onMouseUp === "function") migo.onMouseUp(_forwardMouse("mouseup"));

  // ---- Wheel -> DOM wheel event (no touch equivalent, no compat gating). ----
  if (typeof migo.onWheel === "function") {
    migo.onWheel((e) => {
      const ev = new WheelEvent("wheel", {
        bubbles: true, cancelable: true,
        deltaX: e.deltaX, deltaY: e.deltaY, deltaZ: e.deltaZ, deltaMode: e.deltaMode,
      });
      ev.timeStamp = e.timeStamp;
      _emit(ev, _elementAt(e.x, e.y));
    });
  }


  // ---- Physical keyboard -> DOM keydown/keyup. ------------------------------
  // HTML5 games listen via `window`/`document` addEventListener (WASD, arrows).
  // migo.onKeyDown/onKeyUp already carry DOM `key`/`code`/modifiers.
  // A keydown that produces a character, and that no listener cancelled, is followed by a keypress, as a browser
  // fires one (Ctrl and Meta chords produce none): the event text input reads in engines older than `beforeinput` --
  // Emscripten's SDL2 and GLFW take their text-input events from it.
  // A key event goes where a browser sends it: to the focused element (`document.activeElement`, which an element's
  // focus() sets -- Ebitengine and Godot focus their canvas and listen for keys on it), else <body>, bubbling through
  // its ancestors to document and window. Sent to document and window alone, a canvas's own listeners never heard a
  // key: Ebitengine's 2048 did not move a tile.
  const _keyTarget = () => {
    const focused = document.activeElement;
    if (focused && focused !== document && typeof focused.dispatchEvent === "function") return focused;
    return document.body || canvas;
  };
  const _forwardKey = (type) => (e) => {
    const init = {
      bubbles: true, cancelable: true,
      key: e.key, code: e.code,
      ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
      repeat: e.repeat,
    };
    const ev = new KeyboardEvent(type, init);
    ev.timeStamp = e.timeStamp;
    _emit(ev, _keyTarget());
    if (type !== "keydown" || ev.defaultPrevented || e.ctrlKey || e.metaKey || !keyCharCode(e.key)) return;
    const press = new KeyboardEvent("keypress", init);
    press.timeStamp = e.timeStamp;
    _emit(press, _keyTarget());
  };
  if (typeof migo.onKeyDown === "function") migo.onKeyDown(_forwardKey("keydown"));
  if (typeof migo.onKeyUp === "function") migo.onKeyUp(_forwardKey("keyup"));

  // ---- IME composition -> DOM compositionstart/update/end. ------------------
  // CJK text input reads `event.data` (the running preedit) on these events.
  // migo publishes onComposition* with `{type, data}`.
  const _forwardComposition = (type) => (e) => {
    // Like keys: to the focused element (an <input> a game focused for text entry), bubbling to document and window.
    _emit(new CompositionEvent(type, { bubbles: true, cancelable: true, data: e.data }), _keyTarget());
  };
  if (typeof migo.onCompositionStart === "function") migo.onCompositionStart(_forwardComposition("compositionstart"));
  if (typeof migo.onCompositionUpdate === "function") migo.onCompositionUpdate(_forwardComposition("compositionupdate"));
  if (typeof migo.onCompositionEnd === "function") migo.onCompositionEnd(_forwardComposition("compositionend"));

  // ---- App lifecycle -> DOM Page Visibility (document.hidden + change event). -
  // HTML5 games pause audio and their loop on `visibilitychange` and read
  // `document.hidden`. migo fires onShow/onHide; wire them to the visibility
  // state and event. The state is set BEFORE dispatch so a handler reading
  // `document.hidden` sees the new value, as the spec requires.
  const _setVisibility = (hidden) => {
    setDocumentVisibility(hidden ? "hidden" : "visible");
    const ev = new Event("visibilitychange", { bubbles: true, cancelable: false });
    ev.target = document;
    document.dispatchEvent(ev);
    if (typeof document.onvisibilitychange === "function") try { document.onvisibilitychange(ev); } catch {}
  };
  if (typeof migo.onHide === "function") migo.onHide(() => _setVisibility(true));
  if (typeof migo.onShow === "function") migo.onShow(() => _setVisibility(false));

  // 2b. Gamepad connection events. Browsers fire these on window only -- not on
  //     document and not on the canvas -- so unlike touch above this routes to
  //     exactly one target.
  connectGamepadEvents((event) => {
    _winTarget.dispatchEvent(event);
    const sink = globalThis["on" + event.type];
    if (typeof sink === "function") try { sink(event); } catch {}
  });

  // 2c. A promise rejected with no handler: `unhandledrejection` at the window, then its handler attribute
  //     (promise-rejection.js). What a handler throws is reported, as any listener's is.
  connectUnhandledRejections((event) => {
    event.target = globalThis;
    _winTarget.dispatchEvent(event);
    const handler = globalThis.onunhandledrejection;
    if (typeof handler === "function") {
      try {
        if (handler.call(globalThis, event) === false) event.preventDefault();
      } catch (error) {
        reportException(error);
      }
    }
  });

  // 3. Publish the BOM/DOM surface on globalThis. Properties go through
  //    Object.defineProperty so that subsequent assignment by engine code
  //    (e.g. `window.innerWidth = ...`) works (writable: true).
  const surface = {
    // BOM scalars (data values, snapshotted; bom.js refreshes on resize)
    innerWidth: bom.innerWidth, innerHeight: bom.innerHeight,
    outerWidth: bom.outerWidth, outerHeight: bom.outerHeight,
    screenWidth: bom.screenWidth, screenHeight: bom.screenHeight,
    devicePixelRatio: bom.devicePixelRatio,
    screen: bom.screen,
    // Nothing scrolls: the game is the viewport. Engines add these to a touch's page coordinates.
    pageXOffset: 0, pageYOffset: 0, scrollX: 0, scrollY: 0,
    // The page's origin is https://game (origin.js): a secure context, as an https page is. Not cross-origin isolated:
    // no host sends the headers that would make SharedArrayBuffer a page's to use.
    isSecureContext: true, crossOriginIsolated: false,
    scrollTo() {}, scroll() {}, scrollBy() {},
    // The game's window is the focused one while it is shown, so focusing it does nothing and so does blurring it
    // (Excalibur focuses the window when it starts).
    focus() {}, blur() {},
    getComputedStyle,
    // A touch host's window has the touch handlers, as `document` already does here (navigator.maxTouchPoints is 5):
    // `'ontouchstart' in window` is how engines tell a touch screen from a mouse.
    ontouchstart: null, ontouchmove: null, ontouchend: null, ontouchcancel: null,
    onunhandledrejection: null,
    // BOM stubs
    navigator, location,
    // DOM
    document,
    // Constructors / classes
    HTMLElement, Element, Node, DocumentFragment, Document, HTMLDocument, CharacterData, Text, Comment,
    HTMLImageElement, HTMLCanvasElement, HTMLAudioElement,
    HTMLMediaElement, HTMLVideoElement, HTMLStyleElement, HTMLLinkElement, HTMLInputElement, HTMLTextAreaElement, HTMLFormElement,
    SVGElement, SVGTextContentElement,
    EventTarget, Event, Touch, TouchEvent, MouseEvent, PointerEvent, WheelEvent, KeyboardEvent, CompositionEvent, DeviceMotionEvent, GamepadEvent,
    FocusEvent, InputEvent, SubmitEvent,
    Image, Audio,
    XMLHttpRequest, WebSocket, FileReader,
    localStorage,
    // window EventTarget surface (touch/resize/etc.). Games commonly do
    // `window.addEventListener('touchstart', ...)`.
    addEventListener: (type, listener, opts) => _winTarget.addEventListener(type, listener, opts),
    removeEventListener: (type, listener, opts) => _winTarget.removeEventListener(type, listener, opts),
    dispatchEvent: (event) => _winTarget.dispatchEvent(event),
  };

  // `Intl` is absent under Migo's no-i18n V8; provide the polyfill, but never
  // clobber a real `Intl` (e.g. a future ICU-enabled build or a host browser).
  if (!globalThis.Intl) surface.Intl = Intl;

  // Standard globals a browser has and Migo's V8 does not. Published only when absent, so a host that has the real
  // ones (a browser, Node under test) keeps them.
  if (typeof globalThis.DOMException !== "function") surface.DOMException = DOMException;
  if (typeof globalThis.atob !== "function") surface.atob = atob;
  if (typeof globalThis.btoa !== "function") surface.btoa = btoa;
  // Loaders assume these: TextDecoder for JSON and glTF, Blob and fetch for assets, AbortController for cancelling them.
  // DOMParser and XMLSerializer: Egret builds a parser while its web platform loads; Cocos and Laya read .fnt/.tmx/.plist with them.
  // Worker: PixiJS v8 loads textures through one; three.js's and Babylon's decoders run in one (worker.js).
  // FontFace: PixiJS's web-font loader, and any game that loads a font the way a page does (font-face.js).
  // ReadableStream: a body read as it arrives, and a body made of one (Godot's loader, three.js's FileLoader; streams.js);
  // WritableStream, TransformStream, CompressionStream and DecompressionStream: a body inflated through a pipe
  // (PlayCanvas, melonJS), a save compressed (compression.js).
  // CustomEvent and ErrorEvent (events.js); MessageChannel, MessagePort, MessageEvent: a scheduler's task source and a
  // conversation's two ends (message-channel.js); OffscreenCanvas: a host canvas in no document (offscreen-canvas.js).
  // The CSSOM's interfaces: a page adds a rule -- most often an @font-face -- through a <style>'s sheet (cssom.js).
  const standard = { CSSStyleDeclaration, StyleSheet, CSSStyleSheet, StyleSheetList, CSSRuleList, CSSRule, CSSStyleRule, CSSGroupingRule, CSSMediaRule, CSSFontFaceRule, MediaList, TextEncoder, TextDecoder, Blob, File, FormData, AbortController, AbortSignal, Headers, Request, Response, fetch, DOMParser, XMLSerializer, Worker, FontFace, FontFaceSet, FontFaceSetLoadEvent, ReadableStream, ReadableStreamDefaultReader, WritableStream, WritableStreamDefaultWriter, TransformStream, CompressionStream, DecompressionStream, ProgressEvent, ScreenOrientation, ResizeObserver, ResizeObserverEntry, ResizeObserverSize, IntersectionObserver, IntersectionObserverEntry, MutationObserver, MutationRecord, CustomEvent, ErrorEvent, PromiseRejectionEvent, MessageChannel, MessagePort, MessageEvent, OffscreenCanvas };
  for (const name of Object.keys(standard)) {
    if (typeof globalThis[name] === "undefined") surface[name] = standard[name];
  }
  // matchMedia: Defold's loader watches the pixel ratio through one, and engines size their UI by orientation and width
  // (match-media.js). Answered against this window's metrics.
  if (typeof globalThis.matchMedia !== "function") {
    surface.matchMedia = createMatchMedia(globalThis);
    surface.MediaQueryList = MediaQueryList;
  }
  // crypto.getRandomValues / randomUUID: content calls them synchronously (Emscripten's /dev/urandom and getentropy --
  // Godot's mbedTLS entropy -- uuid, nanoid); the platform's random source answers through a callback, so they come from
  // a ChaCha20 generator keyed from it (crypto.js).
  const random = installCrypto(globalThis);
  if (random) {
    surface.crypto = random.crypto;
    if (typeof globalThis.Crypto === "undefined") surface.Crypto = random.Crypto;
  }
  // AudioWorklet: the platform's WebAudioContext has none; Godot 4's web export loads a processor whatever its audio
  // driver. Run on the runtime's ScriptProcessorNode (audio-worklet.js); AudioWorkletNode is the window global.
  const worklet = installAudioWorklet(globalThis);
  if (worklet.AudioWorkletNode && typeof globalThis.AudioWorkletNode === "undefined") surface.AudioWorkletNode = worklet.AudioWorkletNode;
  // IndexedDB: a Unity build mounts its persistent data path on it (emscripten's IDBFS) and aborts without one; Godot,
  // Construct and localForage keep saves there. Kept in the game's user data (idb/api.js).
  if (typeof globalThis.indexedDB === "undefined") {
    surface.indexedDB = createIndexedDB(fileStorage(globalThis.migo));
    Object.assign(surface, {
      IDBFactory, IDBDatabase, IDBTransaction, IDBObjectStore, IDBIndex, IDBCursor, IDBCursorWithValue, IDBKeyRange,
      IDBRequest, IDBOpenDBRequest, IDBVersionChangeEvent, DOMStringList,
    });
  }
  // `URL.createObjectURL` throws in the runtime's URL; Phaser 3 loads all its images through it. And `createImageBitmap`
  // takes a Blob (Pixi: fetch -> blob -> createImageBitmap).
  installObjectURLs(globalThis.URL);
  if (typeof globalThis.createImageBitmap === "function" && !globalThis.createImageBitmap._migoBlobAware) {
    const wrapped = wrapCreateImageBitmap(globalThis.createImageBitmap);
    wrapped._migoBlobAware = true;
    surface.createImageBitmap = wrapped;
  }

  for (const key of Object.keys(surface)) {
    try {
      Object.defineProperty(globalThis, key, {
        value: surface[key],
        writable: true,
        enumerable: true,
        configurable: true,
      });
    } catch {
      // some host-defined globals may be non-configurable; skip them.
    }
  }

  // 4. Window self-references that engines depend on, and the global object a Window (window.js).
  if (typeof globalThis.Window !== "function") {
    globalThis.Window = Window;
    adoptWindowPrototype(globalThis);
  }
  // `Object.prototype.toString.call(window)` is "[object Window]", how Konva (`Konva.isBrowser`) tells a browser from a
  // server: answered "[object Object]", it built no DOM, and its layers' canvases never reached the document. Through
  // Window.prototype where the global took it, on the global itself where it could not.
  if (Object.prototype.toString.call(globalThis) !== "[object Window]") {
    try {
      Object.defineProperty(globalThis, Symbol.toStringTag, { value: "Window", configurable: true });
    } catch {
      // a host that forbids it keeps its own tag
    }
  }
  if (!globalThis.window) globalThis.window = globalThis;
  if (!globalThis.self) globalThis.self = globalThis;
  if (!globalThis.parent) globalThis.parent = globalThis;
  if (!globalThis.top) globalThis.top = globalThis;

  // 5. addEventListener on the window: route to document.
  if (typeof globalThis.addEventListener !== "function") {
    globalThis.addEventListener = (t, l) => document.addEventListener(t, l);
    globalThis.removeEventListener = (t, l) => document.removeEventListener(t, l);
    globalThis.dispatchEvent = (e) => document.dispatchEvent(e);
  }

  // 6. What the window shows: the canvases in the document (display.js). The page's frame callbacks run here, so the
  //    screen can show a canvas the engine put in the document once they have drawn.
  installDisplay(globalThis, document);
  // A resize of the window is a size an observed element may have changed with (resize-observer.js).
  globalThis.addEventListener("resize", requestResizeCheck);
  globalThis.addEventListener("resize", requestIntersectionCheck);

  // 7. DOM lifecycle events. Browser-targeted engines commonly boot from
  //    `window.addEventListener('load', ...)` or `DOMContentLoaded` (e.g.
  //    Phaser's game entry is `window.addEventListener('load', () => new
  //    Phaser.Game(cfg))`). A real browser fires these AFTER a `<script defer>`
  //    game has run and registered its listeners. The adapter+game prelude runs
  //    in one synchronous turn, so defer to a macrotask — by then the game's
  //    top-level code has registered its listeners. readyState walks
  //    "loading" → "interactive" (DOMContentLoaded) → "complete" (load),
  //    matching the sequence a deferred script observes on the web. Fires once
  //    (the whole block is guarded by `__migoWebAdapterInjected`).
  const _setReadyState = (state) => {
    document.readyState = state;
    const ev = { type: "readystatechange", target: document, currentTarget: document };
    document.dispatchEvent(ev);
    if (typeof document.onreadystatechange === "function") {
      try { document.onreadystatechange(ev); } catch {}
    }
  };
  const _fireDomLifecycle = () => {
    // The document is ready from here: canvases engines create now (Phaser boots on DOMContentLoaded) are
    // display candidates; the ones made while the script loaded were feature probes (document.js).
    document._domReady = true;
    _setReadyState("interactive");
    const domReady = { type: "DOMContentLoaded", target: document, currentTarget: document };
    document.dispatchEvent(domReady);
    _winTarget.dispatchEvent(domReady); // some libs listen for it on window
    _setReadyState("complete");
    const load = { type: "load", target: globalThis, currentTarget: globalThis };
    _winTarget.dispatchEvent(load);     // window 'load' listeners
    document.dispatchEvent(load);        // and document, for engines that listen there
    if (typeof globalThis.onload === "function") { try { globalThis.onload(load); } catch {} }
    if (typeof document.onload === "function") { try { document.onload(load); } catch {} }
  };
  // 8. What a worker's global scope reads from this one (worker.js): the platform's names, which are all here now, and
  //    nothing the game defines from here on.
  settlePlatformNames();

  // Defer past the current synchronous turn. Prefer a macrotask (matches the
  // browser, where load is a task, not a microtask); fall back if unavailable.
  if (typeof setTimeout === "function") setTimeout(_fireDomLifecycle, 0);
  else if (typeof queueMicrotask === "function") queueMicrotask(_fireDomLifecycle);
  else Promise.resolve().then(_fireDomLifecycle);
}

export default globalThis;
