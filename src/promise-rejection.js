// PromiseRejectionEvent and the window's `unhandledrejection` (HTML 8.1.4.7): a promise rejected with no handler is
// told to the window as a cancelable event carrying the promise and its reason, and to `window.onunhandledrejection`.
// The runtime reports such a rejection to `migo.onUnhandledRejection` listeners; this turns each into the event.
//
// Without the constructor, core-js 2 -- the babel-polyfill many webpack bundles carry -- takes the runtime's Promise
// for one that does not track rejections and replaces the global Promise with its own: slower, scheduling its callbacks
// through a MutationObserver, and not the promise `async` functions return. It keeps the native one where
// `typeof PromiseRejectionEvent == "function"`; the event is what makes that answer true.
//
// A rejection handled later is not told as `rejectionhandled`: the runtime has no listener for it.
import { Event } from "./events.js";

export class PromiseRejectionEvent extends Event {
  constructor(type, init) {
    if (arguments.length < 2) {
      throw new TypeError(`Failed to construct 'PromiseRejectionEvent': 2 arguments required, but only ${arguments.length} present.`);
    }
    if (init === null || typeof init !== "object" || !("promise" in init)) {
      throw new TypeError("Failed to construct 'PromiseRejectionEvent': Failed to read the 'promise' property from 'PromiseRejectionEventInit': Required member is undefined.");
    }
    super(type, init);
    this.promise = init.promise;
    this.reason = init.reason;
  }
}

/// Each rejection the runtime reports as unhandled, to `dispatch` as an `unhandledrejection` event. Whether the
/// runtime reports them.
export function connectUnhandledRejections(dispatch) {
  const runtime = globalThis.migo;
  if (!runtime || typeof runtime.onUnhandledRejection !== "function") return false;
  runtime.onUnhandledRejection((report) => {
    const { promise, reason } = report || {};
    dispatch(new PromiseRejectionEvent("unhandledrejection", { cancelable: true, promise, reason }));
  });
  return true;
}
