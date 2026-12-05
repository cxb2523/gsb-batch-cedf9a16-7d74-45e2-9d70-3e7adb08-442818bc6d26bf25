// A document's base URL from a <base href>. Run with `node tests/document-base.test.mjs`.
//
// A page that is not at the package root -- LittleJS's examples are examples/<name>/index.html, loading `tiles.png`
// beside themselves and importing `../../dist/littlejs.esm.js` -- has its own URL as its base in a browser. Here the
// package root is the origin's root (https://game/), so such a page says its base with <base href>, as HTML lets any
// document; games/page.mjs makes one for a page in a subdirectory.
//
// Contract:
//  - With no <base>, document.baseURI is https://game/ and a relative URL is left as it is (package-relative).
//  - The first <base href> in the document sets the base -- inserted with its href or given it there: document.baseURI follows it, and a relative reference
//    resolves against it -- `tiles.png`, `./a/b.png`, `../../dist/x.js` (clamped at the root), keeping ?query and #hash;
//    an origin-relative path, the game's own https URLs, data: and other schemes are unchanged.
//  - A later <base> changes nothing (HTML: the first one with an href).
//  - A <script src> written relative to it is read from the directory the base names.

import assert from "node:assert/strict";

const read = [];
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 400, windowHeight: 800, screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  getSystemInfoSync: () => ({ platform: "android", system: "x", language: "en", version: "1", screenWidth: 400, screenHeight: 800, pixelRatio: 1 }),
  onWindowResize: () => {},
  createImage: () => ({}), createCanvas: () => ({ getContext: () => ({}) }),
  createInnerAudioContext: () => ({ onCanplay(){}, onPlay(){}, onPause(){}, onEnded(){}, onError(){}, play(){}, pause(){}, seek(){} }),
  getStorageInfoSync: () => ({ keys: [] }), getStorageSync: () => "", setStorageSync: () => {}, removeStorageSync: () => {}, clearStorageSync: () => {},
  request: () => ({ abort() {} }), connectSocket: () => ({ onOpen(){}, onMessage(){}, onClose(){}, onError(){}, send(){}, close(){} }),
  getFileSystemManager: () => ({ readFileSync: (path) => { read.push(path); return "globalThis.__ran = (globalThis.__ran || 0) + 1;"; } }),
};

await import("../src/index.js");
const { withinPackage } = await import("../src/origin.js");

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log("ok -", name); } catch (e) { failures++; console.error("FAIL -", name, "\n   ", e.message); }
}

await check("with no <base>, the base is the origin's root and a relative URL stays as written", () => {
  assert.equal(document.baseURI, "https://game/");
  assert.equal(withinPackage("tiles.png"), "tiles.png");
  assert.equal(withinPackage("https://game/a/b.png"), "/a/b.png");
});

await check("a <base> takes effect when its href is given to it in the document, too", () => {
  const base = document.createElement("base");
  document.head.appendChild(base);
  assert.equal(document.baseURI, "https://game/", "no href, no base");
  base.setAttribute("href", "examples/breakout/");
  assert.equal(document.baseURI, "https://game/examples/breakout/");
});

await check("the first <base href> sets the base, and relative references resolve against it", () => {
  assert.equal(document.baseURI, "https://game/examples/breakout/");
  assert.equal(withinPackage("tiles.png"), "/examples/breakout/tiles.png");
  assert.equal(withinPackage("./sounds/hit.wav"), "/examples/breakout/sounds/hit.wav");
  assert.equal(withinPackage("../../dist/littlejs.esm.js"), "/dist/littlejs.esm.js");
  assert.equal(withinPackage("../../../../too-far.png"), "/too-far.png", "clamped at the package root");
  assert.equal(withinPackage("levels/1.json?v=2#top"), "/examples/breakout/levels/1.json?v=2#top");
  assert.equal(withinPackage("/abs.png"), "/abs.png");
  assert.equal(withinPackage("https://game/x.png"), "/x.png");
  assert.equal(withinPackage("data:image/png;base64,AAAA"), "data:image/png;base64,AAAA");
  assert.equal(withinPackage("https://example.com/a.png"), "https://example.com/a.png");
  assert.equal(withinPackage("#frag"), "#frag");
});

await check("a later <base> changes nothing", () => {
  const second = document.createElement("base");
  second.setAttribute("href", "elsewhere/");
  document.head.appendChild(second);
  assert.equal(document.baseURI, "https://game/examples/breakout/");
});

await check("a <script src> written relative to the base is read from its directory", async () => {
  const script = document.createElement("script");
  script.src = "game.js";
  const loaded = new Promise((resolve, reject) => { script.onload = resolve; script.onerror = reject; });
  document.body.appendChild(script);
  await loaded;
  assert.ok(read.includes("examples/breakout/game.js"), `read: ${read.join(", ")}`);
  assert.equal(globalThis.__ran, 1);
});

await check("document.currentScript is the classic script while it runs, and null otherwise", async () => {
  assert.equal(document.currentScript, null);
  globalThis.__seen = undefined;
  const fsm = migo.getFileSystemManager;
  migo.getFileSystemManager = () => ({ readFileSync: () => "globalThis.__seen = document.currentScript;" });
  const script = document.createElement("script");
  script.src = "../../dist/box2d.wasm.js";
  const loaded = new Promise((resolve) => { script.onload = resolve; });
  document.body.appendChild(script);
  await loaded;
  migo.getFileSystemManager = fsm;
  assert.equal(globalThis.__seen, script, "the element itself, as Emscripten reads its src");
  assert.equal(document.currentScript, null, "reset after");
});

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log("all document-base checks passed");
