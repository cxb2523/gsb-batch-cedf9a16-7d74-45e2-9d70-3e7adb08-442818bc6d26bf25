// A page's @font-face loads its font though nothing reads the style sheet (src/style-sheets.js). Sheets are parsed when
// something first asks for one; the fonts were looked at only once some @font-face rule had been parsed, so a page that
// declares its font in a <style> and never touches the sheet -- OpenFL's Pirate Pig, most pages -- never loaded it, and
// its text was drawn in the fallback font. This runs in a process of its own: no rule of any other test parsed first.
import assert from "node:assert/strict";

const registered = [];
const files = {
  "css/fonts.css": "@font-face { font-family: Linked; src: url(fonts/linked.ttf) }",
};
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => ({ width: 0, height: 0, style: {}, getContext: () => ({}), toDataURL: () => "data:," }),
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
  loadFont(path, family) {
    registered.push({ path, family });
    return family;
  },
  getFileSystemManager: () => ({
    readFileSync(path) {
      if (!(path in files)) throw new Error("readFileSync:fail no such file or directory " + path);
      return files[path];
    },
  }),
};

await import("../src/index.js");
const { document } = globalThis;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const faces = () => [...document.fonts].map((face) => [face.family, face.status]);

// Pirate Pig's page, as it is: a cross-browser `src` -- the .eot alone, then the .eot, .svg, .woff and .ttf -- in the
// <style> of its <head>. The later `src` is the one that counts, and of it the first source the runtime reads.
const style = document.createElement("style");
style.textContent = `
		html,body { margin: 0; padding: 0; height: 100%; overflow: hidden; }
		@font-face {
			font-family: 'Freebooter';
			src: url('fonts/FreebooterUpdated.eot');
			src: url('fonts/FreebooterUpdated.eot?#iefix') format('embedded-opentype'),
			url('fonts/FreebooterUpdated.svg#my-font-family') format('svg'),
			url('fonts/FreebooterUpdated.woff') format('woff'),
			url('fonts/FreebooterUpdated.ttf') format('truetype');
			font-weight: normal;
			font-style: normal;
		}
	`;
document.head.appendChild(style);
await settle();
assert.deepEqual(faces(), [["Freebooter", "loaded"]], "the page's font is in document.fonts, loaded");
assert.deepEqual(registered, [{ path: "fonts/FreebooterUpdated.woff", family: "Freebooter" }]);
assert.equal(document.fonts.check("60px 'Freebooter'"), true);

// A linked sheet nobody reads, likewise.
registered.length = 0;
const link = document.createElement("link");
link.setAttribute("rel", "stylesheet");
link.setAttribute("href", "css/fonts.css");
document.head.appendChild(link);
await settle();
assert.deepEqual(faces(), [["Freebooter", "loaded"], ["Linked", "loaded"]]);
assert.deepEqual(registered, [{ path: "css/fonts/linked.ttf", family: "Linked" }]);

// New text in the <style> is a new sheet: its font replaces the old one, still without the sheet read.
registered.length = 0;
style.textContent = "@font-face { font-family: Other; src: url(fonts/other.otf) format('opentype') }";
await settle();
assert.deepEqual(faces(), [["Linked", "loaded"], ["Other", "loaded"]]);
assert.deepEqual(registered, [{ path: "fonts/other.otf", family: "Other" }]);

// A change that touches no sheet loads nothing again.
registered.length = 0;
document.body.appendChild(document.createElement("div"));
await settle();
assert.deepEqual(registered, []);

console.log("page-font-face tests: all passed");
