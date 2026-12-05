// A page's classic scripts share the global lexical scope when the runtime can run them as Scripts. Run with
// `node tests/classic-script-scope.test.mjs`.
//
// Contract:
//  - With the runtime's `Symbol.for("migo.evaluateScript")`, a <script src> is handed to it -- its source and its URL
//    within the package (https://game/<path>) -- so a top-level const of one script is the next one's binding.
//  - What it throws is reported and the script still fires `load`, as an eval's did.

import assert from "node:assert/strict";
import vm from "node:vm";

const sources = { "examples/a.js": "const tileSize = 16;", "examples/b.js": "globalThis.__seen = tileSize;", "examples/c.js": "missing.thing;" };
const evaluated = [];
// The runtime's reportError (the game's onError listeners): where an uncaught exception goes.
const reported = [];
globalThis.reportError = (error) => reported.push(error);
// What the runtime does: compile as a Script in this realm (node's vm.runInThisContext is that).
globalThis[Symbol.for("migo.evaluateScript")] = (code, url) => {
  evaluated.push(url);
  return vm.runInThisContext(code, { filename: url });
};
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 400, windowHeight: 800, screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  getSystemInfoSync: () => ({ platform: "android", system: "x", language: "en", version: "1", screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  onWindowResize: () => {},
  createImage: () => ({}), createCanvas: () => ({ getContext: () => ({}) }),
  createInnerAudioContext: () => ({ onCanplay(){}, onPlay(){}, onPause(){}, onEnded(){}, onError(){}, play(){}, pause(){}, seek(){} }),
  getStorageInfoSync: () => ({ keys: [] }), getStorageSync: () => "", setStorageSync: () => {}, removeStorageSync: () => {}, clearStorageSync: () => {},
  request: () => ({ abort() {} }), connectSocket: () => ({ onOpen(){}, onMessage(){}, onClose(){}, onError(){}, send(){}, close(){} }),
  getFileSystemManager: () => ({ readFileSync: (path) => sources[path] }),
  onError: () => {},
};

await import("../src/index.js");

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log("ok -", name); } catch (e) { failures++; console.error("FAIL -", name, "\n   ", e.message); }
}

const load = (src) => new Promise((resolve) => {
  const script = document.createElement("script");
  script.src = src;
  script.onload = () => resolve("load");
  script.onerror = () => resolve("error");
  document.body.appendChild(script);
});

await check("a script's top-level const is the next script's binding", async () => {
  assert.equal(await load("examples/a.js"), "load");
  assert.equal(await load("examples/b.js"), "load");
  assert.equal(globalThis.__seen, 16);
  assert.deepEqual(evaluated, ["https://game/examples/a.js", "https://game/examples/b.js"]);
});

await check("what a script throws is reported, and it still loads", async () => {
  assert.equal(await load("examples/c.js"), "load");
  assert.equal(evaluated.at(-1), "https://game/examples/c.js");
  assert.ok(reported.some((e) => e instanceof ReferenceError), "reported: " + reported);
});

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("all classic-script checks passed");
