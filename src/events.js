// Browser-style Event classes: what content constructs, and what the adapter dispatches for the runtime's input (touch,
// pointer, mouse, wheel, keyboard), with the fields and methods engines read on a browser's.

export class Event {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = !!init.bubbles;
    this.cancelable = !!init.cancelable;
    this.target = null;
    this.currentTarget = null;
    this.timeStamp = Date.now();
    this.defaultPrevented = false;
  }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() {}
  // The listeners after the current one on the same target are skipped (EventTarget.dispatchEvent reads the flag).
  stopImmediatePropagation() { this._stopImmediate = true; }
}

// ProgressEvent: how a page is told a load's progress. three.js's FileLoader makes one for every chunk it reads from a
// streamed body; without the constructor that load ended in a ReferenceError.
export class ProgressEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.lengthComputable = !!init.lengthComputable;
    this.loaded = Number(init.loaded) || 0;
    this.total = Number(init.total) || 0;
  }
}

// UI Events' modifier state, shared by MouseEvent and KeyboardEvent (TouchEvent has the four flags but no method).
// getModifierState(key) answers the four from their flags and the lock and other keys from the event's init
// (`modifierCapsLock`, ...), false when not given: Migo's key and pointer events carry no lock state. Ebitengine calls it
// on every mousedown and keydown, unguarded -- without it, a Go program's first click or key panicked and exited.
const MODIFIER_FLAGS = { Alt: "altKey", Control: "ctrlKey", Meta: "metaKey", Shift: "shiftKey" };
const OTHER_MODIFIERS = ["AltGraph", "CapsLock", "Fn", "FnLock", "Hyper", "NumLock", "ScrollLock", "Super", "Symbol", "SymbolLock"];
function initModifiers(event, init) {
  event.ctrlKey = !!init.ctrlKey;
  event.shiftKey = !!init.shiftKey;
  event.altKey = !!init.altKey;
  event.metaKey = !!init.metaKey;
  const others = new Set();
  for (const key of OTHER_MODIFIERS) if (init["modifier" + key]) others.add(key);
  Object.defineProperty(event, "_otherModifiers", { value: others });
}
function getModifierState(key) {
  const flag = MODIFIER_FLAGS[key];
  if (flag) return !!this[flag];
  return !!(this._otherModifiers && this._otherModifiers.has(key));
}

// UIEvent's `view` (the window the event happened in) and `detail` (for a mouse button, the click count).
function initUIEvent(event, init, detail) {
  event.view = init.view !== undefined ? init.view : (typeof window === "object" ? window : null);
  event.detail = init.detail !== undefined ? Number(init.detail) || 0 : detail;
}

export class TouchEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.touches = init.touches || [];
    this.targetTouches = init.targetTouches || this.touches;
    this.changedTouches = init.changedTouches || this.touches;
    this.ctrlKey = !!init.ctrlKey;
    this.shiftKey = !!init.shiftKey;
    this.altKey = !!init.altKey;
    this.metaKey = !!init.metaKey;
    initUIEvent(this, init, 0);
  }
}

export class MouseEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.clientX = init.clientX || 0;
    this.clientY = init.clientY || 0;
    this.pageX = init.pageX || this.clientX;
    this.pageY = init.pageY || this.clientY;
    // The app owns the screen and its canvas starts at the window's origin, so screen and offset are the client point.
    this.screenX = init.screenX === undefined ? this.clientX : init.screenX;
    this.screenY = init.screenY === undefined ? this.clientY : init.screenY;
    this.offsetX = init.offsetX === undefined ? this.clientX : init.offsetX;
    this.offsetY = init.offsetY === undefined ? this.clientY : init.offsetY;
    this.x = this.clientX;
    this.y = this.clientY;
    this.button = init.button || 0;
    this.buttons = init.buttons || 0;
    this.movementX = init.movementX || 0;
    this.movementY = init.movementY || 0;
    initModifiers(this, init);
    // A button's down, up and click are its first click; a double click's is its second.
    initUIEvent(this, init, type === "dblclick" ? 2 : (type === "mousedown" || type === "mouseup" || type === "click") ? 1 : 0);
    this.relatedTarget = init.relatedTarget || null;
  }
  getModifierState(key) { return getModifierState.call(this, key); }
}

// The Pointer Events interface: what an engine reads when it listens for `pointerdown` instead of touch and mouse
// (Babylon.js, three.js's OrbitControls, Pixi when `PointerEvent` exists). `pointerType` says which device, `pointerId`
// which contact, `isPrimary` whether it is the first of its type still down.
export class PointerEvent extends MouseEvent {
  constructor(type, init = {}) {
    super(type, init);
    this.pointerId = init.pointerId || 0;
    this.width = init.width === undefined ? 1 : init.width;
    this.height = init.height === undefined ? 1 : init.height;
    this.pressure = init.pressure || 0;
    this.tangentialPressure = init.tangentialPressure || 0;
    this.tiltX = init.tiltX || 0;
    this.tiltY = init.tiltY || 0;
    this.twist = init.twist || 0;
    this.pointerType = init.pointerType || "";
    this.isPrimary = !!init.isPrimary;
  }
  getCoalescedEvents() { return []; }
  getPredictedEvents() { return []; }
}

// WheelEvent extends MouseEvent in the DOM. deltaMode reports the unit
// (0 = pixel, 1 = line, 2 = page); it is carried, not normalized.
export class WheelEvent extends MouseEvent {
  constructor(type, init = {}) {
    super(type, init);
    this.deltaX = init.deltaX || 0;
    this.deltaY = init.deltaY || 0;
    this.deltaZ = init.deltaZ || 0;
    this.deltaMode = init.deltaMode || 0;
  }
}

// The legacy numbers a browser still puts on a key event, which engines written before `key` and `code` -- and the
// C libraries Emscripten maps (SDL2, GLFW), Phaser, Cocos 2.x, melonJS, OpenFL/Lime -- read to tell which key it was:
// `keyCode` (and `which`) for keydown and keyup, from the physical key, as a browser reports it on a US layout;
// `charCode` for keypress, the character's code point. A key the table does not know falls back to its `key`: a letter's
// upper case, a digit's own code, or 0, as browsers give 0 to keys with no legacy code.
const KEY_CODES = {
  Backspace: 8, Tab: 9, Enter: 13, NumpadEnter: 13, ShiftLeft: 16, ShiftRight: 16, ControlLeft: 17, ControlRight: 17,
  AltLeft: 18, AltRight: 18, Pause: 19, CapsLock: 20, Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, PrintScreen: 44, Insert: 45, Delete: 46,
  MetaLeft: 91, MetaRight: 92, ContextMenu: 93, NumpadMultiply: 106, NumpadAdd: 107, NumpadSubtract: 109,
  NumpadDecimal: 110, NumpadDivide: 111, NumLock: 144, ScrollLock: 145, Semicolon: 186, Equal: 187, Comma: 188,
  Minus: 189, Period: 190, Slash: 191, Backquote: 192, BracketLeft: 219, Backslash: 220, BracketRight: 221, Quote: 222,
  IntlBackslash: 226,
};
function legacyKeyCode(code, key) {
  if (Object.prototype.hasOwnProperty.call(KEY_CODES, code)) return KEY_CODES[code];
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) return m[1].charCodeAt(0);
  if ((m = /^Digit([0-9])$/.exec(code))) return 48 + Number(m[1]);
  if ((m = /^Numpad([0-9])$/.exec(code))) return 96 + Number(m[1]);
  if ((m = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code))) return 111 + Number(m[1]);
  if (typeof key === "string" && key.length === 1) {
    const upper = key.toUpperCase();
    if (/^[A-Z0-9]$/.test(upper)) return upper.charCodeAt(0);
  }
  return 0;
}
// The character a key produces, as keypress reports it: Enter's 13, a single character's code point, else none.
export function keyCharCode(key) {
  if (key === "Enter") return 13;
  if (typeof key !== "string" || key.length === 0) return 0;
  const point = key.codePointAt(0);
  return key.length === (point > 0xffff ? 2 : 1) ? point : 0;
}
// Which of a pair the key is, or the numeric keypad: KeyboardEvent.DOM_KEY_LOCATION_*.
function keyLocation(code) {
  if (/Left$/.test(code) && /^(Shift|Control|Alt|Meta)/.test(code)) return 1;
  if (/Right$/.test(code) && /^(Shift|Control|Alt|Meta)/.test(code)) return 2;
  return /^Numpad/.test(code) ? 3 : 0;
}

export class KeyboardEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.key = init.key || "";
    this.code = init.code || "";
    initModifiers(this, init);
    initUIEvent(this, init, 0);
    this.repeat = !!init.repeat;
    this.isComposing = !!init.isComposing;
    this.location = init.location !== undefined ? Number(init.location) || 0 : keyLocation(this.code);
    const pressed = type === "keypress";
    this.charCode = init.charCode !== undefined ? Number(init.charCode) || 0 : pressed ? keyCharCode(this.key) : 0;
    this.keyCode = init.keyCode !== undefined ? Number(init.keyCode) || 0 : pressed ? this.charCode : legacyKeyCode(this.code, this.key);
    this.which = init.which !== undefined ? Number(init.which) || 0 : this.keyCode;
  }
  getModifierState(key) { return getModifierState.call(this, key); }
}
KeyboardEvent.DOM_KEY_LOCATION_STANDARD = 0;
KeyboardEvent.DOM_KEY_LOCATION_LEFT = 1;
KeyboardEvent.DOM_KEY_LOCATION_RIGHT = 2;
KeyboardEvent.DOM_KEY_LOCATION_NUMPAD = 3;

export class CompositionEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.data = init.data != null ? init.data : "";
  }
}

// FocusEvent, InputEvent and SubmitEvent: what a page's form controls fire (text-control.js, focus.js) -- focus moving
// (`relatedTarget`, the element it came from or went to), a text control's value edited (`data`, the text inserted, and
// `inputType`), a form submitted (`submitter`, the button that did it, or null).
export class FocusEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.relatedTarget = init.relatedTarget === undefined ? null : init.relatedTarget;
  }
}

export class InputEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.data = init.data === undefined ? null : init.data;
    this.inputType = init.inputType === undefined ? "" : String(init.inputType);
    this.isComposing = !!init.isComposing;
  }
}

export class SubmitEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.submitter = init.submitter === undefined ? null : init.submitter;
  }
}

// CustomEvent: an event carrying `detail`, what a page dispatches between its own parts (three.js's examples, any
// game's event bus); ErrorEvent: an error as a window or worker reports it (Pixi 8 makes one for a failed asset).
export class CustomEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.detail = init.detail === undefined ? null : init.detail;
  }
  initCustomEvent(type, bubbles, cancelable, detail) {
    this.type = String(type);
    this.bubbles = !!bubbles;
    this.cancelable = !!cancelable;
    this.detail = detail === undefined ? null : detail;
  }
}

export class ErrorEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.message = init.message === undefined ? "" : String(init.message);
    this.filename = init.filename === undefined ? "" : String(init.filename);
    this.lineno = init.lineno >>> 0;
    this.colno = init.colno >>> 0;
    this.error = init.error === undefined ? null : init.error;
  }
}

export class DeviceMotionEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.acceleration = init.acceleration || null;
    this.accelerationIncludingGravity = init.accelerationIncludingGravity || null;
    this.rotationRate = init.rotationRate || null;
    this.interval = init.interval || 0;
  }
}
