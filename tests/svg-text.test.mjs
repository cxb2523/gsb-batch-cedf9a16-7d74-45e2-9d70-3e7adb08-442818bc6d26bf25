// SVG elements from createElementNS (src/svg.js): their own case, the SVG namespace, and the text measuring of
// SVGTextContentElement in the font their style and presentation attributes say. lottie-web measures its fonts with an
// SVG <text> and getComputedTextLength() whenever the page has a body, and threw on the adapter's plain elements.
import assert from "node:assert/strict";

const fonts = [];
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  // A 2D context whose measuring is half the font's size a character, and which records the fonts it was given.
  createCanvas: () => ({
    width: 0, height: 0, toDataURL: () => "data:,",
    getContext() {
      return {
        font: "10px sans-serif",
        measureText(text) {
          fonts.push(this.font);
          return { width: Array.from(text).length * parseFloat(/([0-9.]+)px/.exec(this.font)[1]) / 2 };
        },
      };
    },
  }),
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
};

await import("../src/index.js");
const { document } = globalThis;
const SVG = "http://www.w3.org/2000/svg";

const svg = document.createElementNS(SVG, "svg");
const defs = document.createElementNS(SVG, "defs");
svg.appendChild(defs);
assert.equal(svg.tagName, "svg", "an SVG element keeps its tag's case");
assert.equal(defs.namespaceURI, SVG);
assert.ok(defs instanceof globalThis.SVGElement);
assert.equal(typeof defs.getComputedTextLength, "undefined", "only the elements that hold text measure it");

// As lottie-web's font helper makes it.
const text = document.createElementNS(SVG, "text");
text.style.fontSize = "100px";
text.setAttribute("font-family", "MigoSans");
text.setAttribute("font-style", "normal");
text.setAttribute("font-weight", "700");
text.style.fontFamily = "sans-serif";
defs.appendChild(text);
assert.ok(text instanceof globalThis.SVGTextContentElement);
text.textContent = "MIGO";
assert.equal(text.getComputedTextLength(), 200, "four characters of a 100px font, as the 2D context measures them");
assert.equal(fonts.at(-1), "normal 700 100px sans-serif", "the style's family over the attribute's");
assert.equal(text.getNumberOfChars(), 4);
assert.equal(text.getSubStringLength(1, 2), 100);

// `inherit` and a bare number: the attribute's family, the size in pixels.
const span = document.createElementNS(SVG, "tspan");
span.style.fontFamily = "inherit";
span.setAttribute("font-family", "serif");
span.setAttribute("font-size", "24");
span.textContent = "ab";
assert.equal(span.getComputedTextLength(), 24);
assert.equal(fonts.at(-1), "normal normal 24px serif");

// Another namespace is HTML's, as before.
const div = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
assert.equal(div.tagName, "DIV");

console.log("svg-text tests: all passed");
