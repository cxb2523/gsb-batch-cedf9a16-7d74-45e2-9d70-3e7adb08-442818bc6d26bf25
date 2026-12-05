// The page's scripts run in a browser's global scope: no `require`, no `define`. Run with
// `node tests/page-scope.test.mjs`.
//
// Contract:
//  - The runtime's module functions (`require`, `define`: own, configurable, not enumerable, as the runtime installs
//    them) are still there for the entry after the adapter is installed.
//  - From the page's first script on they are gone: a script sees `typeof require` "undefined", as in a browser.
//    GDevelop's runtime asks `typeof require == "function" ? require("electron") : null` and stopped on Migo's.
//  - A page's own `require` (RequireJS declares one) is the page's: it is not taken away.

import assert from "node:assert/strict";
import vm from "node:vm";

const sources = {
  "first.js": "globalThis.__seen = [typeof require, typeof define];",
  "requirejs.js": "var require = function () { return 'mine'; };",
  "after.js": "globalThis.__after = require();",
};
for (const name of ["require", "define"]) {
  Object.defineProperty(globalThis, name, { value: function platform() { throw new Error("not in the package"); }, writable: true, enumerable: false, configurable: true });
}
globalThis.reportError = (error) => { throw error; };
globalThis[Symbol.for("migo.evaluateScript")] = (code, url) => vm.runInThisContext(code, { filename: url });
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 400, windowHeight: 800, screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  getSystemInfoSync: () => ({ platform: "android", system: "x", language: "en", version: "1", screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  onWindowResize: () => {},
  createImage: () => ({}), createCanvas: () => ({ getContext: () => ({}) }),
  getFileSystemManager: () => ({ readFileSync: (path) => sources[path] }),
  onError: () => {},
};

await import("../src/index.js");

const load = (src) => new Promise((resolve) => {
  const script = document.createElement("script");
  script.src = src;
  script.onload = () => resolve("load");
  script.onerror = () => resolve("error");
  document.body.appendChild(script);
});

assert.equal(typeof require, "function", "the entry still has the platform's require once the adapter is in");
assert.equal(typeof define, "function");
assert.equal(await load("first.js"), "load");
assert.deepEqual(globalThis.__seen, ["undefined", "undefined"], "the page's first script sees no require or define");
assert.ok(!("require" in globalThis) && !("define" in globalThis));
assert.equal(await load("requirejs.js"), "load");
assert.equal(await load("after.js"), "load");
assert.equal(globalThis.__after, "mine", "a page's own require stays");
console.log("page-scope tests: all passed");
