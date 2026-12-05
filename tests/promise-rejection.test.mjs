// A promise rejected with no handler is the window's `unhandledrejection` (src/promise-rejection.js, index.js): a
// cancelable PromiseRejectionEvent with the promise and its reason, at the window's listeners and its
// `onunhandledrejection`, whose `false` cancels it and whose exception is reported. And core-js 2, which replaced the
// runtime's Promise with its own whenever PromiseRejectionEvent was missing, keeps the native one.
import assert from "node:assert/strict";

const reported = [];
globalThis.reportError = (error) => reported.push(error);
let rejected = null;
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => ({ width: 390, height: 844, getContext() { return {}; } }),
  // As the runtime reports one (event/01_event.js): the reason, its message, and the promise.
  onUnhandledRejection(listener) { rejected = listener; },
};
await import("../src/index.js");

// The constructor, as WebIDL has it: the init dictionary and its `promise` are required.
{
  assert.equal(typeof PromiseRejectionEvent, "function");
  assert.throws(() => new PromiseRejectionEvent("unhandledrejection"), TypeError);
  assert.throws(() => new PromiseRejectionEvent("unhandledrejection", { reason: 1 }), TypeError);
  const promise = Promise.resolve();
  const event = new PromiseRejectionEvent("unhandledrejection", { promise, reason: "why", cancelable: true });
  assert.ok(event instanceof Event);
  assert.equal(event.promise, promise);
  assert.equal(event.reason, "why");
  assert.equal(event.cancelable, true);
}

// The runtime's report is the window's event, then its handler attribute.
{
  assert.equal(typeof rejected, "function", "the adapter listens for the runtime's unhandled rejections");
  assert.equal(globalThis.onunhandledrejection, null);
  const seen = [];
  addEventListener("unhandledrejection", (event) => seen.push(["listener", event]));
  globalThis.onunhandledrejection = (event) => { seen.push(["handler", event]); return false; };
  const promise = Promise.reject(new Error("lost"));
  promise.catch(() => {});
  rejected({ reason: new Error("lost"), message: "Error: lost", promise });
  assert.deepEqual(seen.map(([who]) => who), ["listener", "handler"]);
  const [, event] = seen[0];
  assert.equal(event.type, "unhandledrejection");
  assert.equal(event.promise, promise);
  assert.equal(event.reason.message, "lost");
  assert.equal(event.target, globalThis);
  assert.equal(event.defaultPrevented, true, "the handler's false cancels it");

  globalThis.onunhandledrejection = () => { throw new Error("handler threw"); };
  rejected({ reason: 1, message: "1", promise });
  assert.equal(reported.length, 1);
  assert.equal(reported[0].message, "handler threw");
  globalThis.onunhandledrejection = null;
}

// core-js 2's test (es6.promise.js) for whether the native Promise can be kept.
{
  const promise = Promise.resolve(1);
  const FakePromise = function (exec) { exec(() => {}, () => {}); };
  (promise.constructor = {})[Symbol.species] = FakePromise;
  const useNative = typeof PromiseRejectionEvent === "function" && promise.then(() => {}) instanceof FakePromise;
  assert.equal(useNative, true);
}

console.log("promise-rejection tests passed");
