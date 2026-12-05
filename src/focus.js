// Focus moving (HTML 6.6.4, the focus update steps): `document.activeElement` becomes the element focused, or <body>
// when focus leaves one; the element that had it hears `blur` and `focusout`, the one that gets it `focus` and
// `focusin`, each event's `relatedTarget` the other. Key events go to the focused element (index.js). A text control
// takes the platform's keyboard while it has focus and gives it back when it loses focus (text-control.js), so focus
// moving to the game's canvas -- GDevelop focuses its canvas on every pointerdown -- closes the keyboard an <input> opened.
import { FocusEvent } from "./events.js";

/// `event` at `target`, then -- when it bubbles -- at each ancestor, the document and the window, as a browser's
/// dispatch reaches them. Whether no listener cancelled it.
export function fire(target, event) {
  event.target = target;
  target.dispatchEvent(event);
  if (event.bubbles) {
    for (let node = target.parentNode; node; node = node.parentNode) {
      if (typeof node.dispatchEvent === "function") node.dispatchEvent(event);
    }
    const document = globalThis.document;
    if (document && document !== target && typeof document.dispatchEvent === "function") document.dispatchEvent(event);
    if (typeof globalThis.dispatchEvent === "function") globalThis.dispatchEvent(event);
  }
  return !event.defaultPrevented;
}

/// Focus to `element`, or away from the focused element to <body> when `element` is null. An element that is losing
/// focus is told before its events (`_focusLost`: a text control commits its value and closes the keyboard), and one
/// that gained it after them (`_focusGained`).
export function moveFocus(element) {
  const document = globalThis.document;
  if (!document) return;
  const body = document.body || null;
  const was = document.activeElement && document.activeElement !== body ? document.activeElement : null;
  const now = element && element !== body ? element : null;
  if (was === now) return;
  document.activeElement = now || body;
  if (was) {
    if (typeof was._focusLost === "function") was._focusLost();
    if (typeof was.dispatchEvent === "function") {
      fire(was, new FocusEvent("blur", { relatedTarget: now }));
      fire(was, new FocusEvent("focusout", { bubbles: true, relatedTarget: now }));
    }
  }
  if (now) {
    if (typeof now.dispatchEvent === "function") {
      fire(now, new FocusEvent("focus", { relatedTarget: was }));
      fire(now, new FocusEvent("focusin", { bubbles: true, relatedTarget: was }));
    }
    if (typeof now._focusGained === "function" && document.activeElement === now) now._focusGained();
  }
}

/// Focus away from `element` if it has it.
export function blurElement(element) {
  const document = globalThis.document;
  if (document && document.activeElement === element) moveFocus(null);
}
