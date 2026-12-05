// The CSSOM (src/cssom.js) and the fonts its @font-face rules name (src/style-sheets.js). Phaser's own games add their
// font as `document.createElement('style')`, `document.head.appendChild(element)`,
// `element.sheet.insertRule('@font-face { font-family: "bebas"; src: url("assets/fonts/ttf/bebas.ttf") }', 0)`: with no
// `sheet` the scene's init threw, and a font a page's style sheet declared was never loaded at all -- its text was drawn
// in the fallback font.
import assert from "node:assert/strict";

const registered = [];
const files = {
  "css/game.css": "@font-face { font-family: Pixel; src: url(fonts/pixel.woff2) format('woff2'), local(Pixel); font-weight: bold }\n#linked { width: 7px }",
};
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => ({ width: 0, height: 0, getContext: () => ({}), toDataURL: () => "data:," }),
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
  loadFont(path, family) {
    registered.push({ path, family });
    return path.includes("missing") ? null : family;
  },
  getFileSystemManager: () => ({
    readFileSync(path) {
      if (!(path in files)) throw new Error("readFileSync:fail no such file or directory " + path);
      return files[path];
    },
  }),
};

await import("../src/index.js");
const { cascadedValue } = await import("../src/style-sheets.js");
const { document, CSSStyleSheet, CSSRule, CSSStyleRule, CSSMediaRule, CSSFontFaceRule, CSSRuleList, StyleSheetList, MediaList } = globalThis;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let failed = 0;
const test = async (name, fn) => {
  registered.length = 0;
  try { await fn(); console.log("ok   " + name); } catch (e) { failed++; console.log("FAIL " + name + "\n  " + ((e && e.stack) || e)); }
};
const element = (id) => {
  const div = document.createElement("div");
  div.id = id;
  document.body.appendChild(div);
  return div;
};
const style = (text = "") => {
  const s = document.createElement("style");
  if (text) s.textContent = text;
  return s;
};

await test("the interfaces are installed", () => {
  for (const name of ["StyleSheet", "CSSStyleSheet", "StyleSheetList", "CSSRuleList", "CSSRule", "CSSStyleRule", "CSSGroupingRule", "CSSMediaRule", "CSSFontFaceRule", "MediaList"]) {
    assert.equal(typeof globalThis[name], "function", name);
  }
  assert.equal(CSSRule.STYLE_RULE, 1);
  assert.equal(CSSRule.FONT_FACE_RULE, 5);
  assert.ok(document.styleSheets instanceof StyleSheetList);
  assert.equal(document.styleSheets, document.styleSheets, "the same live list");
});

await test("a <style>'s sheet exists while it is in the document, and is the same sheet", () => {
  const s = style();
  assert.equal(s.sheet, null, "not in the document: no sheet");
  const before = document.styleSheets.length;
  document.head.appendChild(s);
  assert.ok(s.sheet instanceof CSSStyleSheet);
  assert.equal(s.sheet, s.sheet);
  assert.equal(s.sheet.ownerNode, s);
  assert.equal(s.sheet.href, null);
  assert.equal(s.sheet.type, "text/css");
  assert.ok(s.sheet.cssRules instanceof CSSRuleList);
  assert.equal(document.styleSheets.length, before + 1);
  assert.equal(document.styleSheets[before], s.sheet);
  assert.equal(document.styleSheets.item(before), s.sheet);
  document.head.removeChild(s);
  assert.equal(s.sheet, null);
  assert.equal(document.styleSheets.length, before);
});

await test("Phaser's font: an @font-face inserted into an empty <style> is loaded and is in document.fonts", async () => {
  const s = document.createElement("style");
  document.head.appendChild(s);
  assert.equal(s.sheet.insertRule('@font-face { font-family: "bebas"; src: url("assets/fonts/ttf/bebas.ttf") format("truetype"); }', 0), 0);
  const [rule] = s.sheet.cssRules;
  assert.ok(rule instanceof CSSFontFaceRule);
  assert.equal(rule.type, 5);
  assert.equal(rule.parentStyleSheet, s.sheet);
  assert.equal(rule.style.getPropertyValue("font-family"), '"bebas"');
  await Promise.resolve();
  const faces = [...document.fonts];
  assert.equal(faces.length, 1);
  assert.equal(faces[0].family, "bebas");
  await document.fonts.ready;
  assert.equal(faces[0].status, "loaded");
  assert.deepEqual(registered, [{ path: "assets/fonts/ttf/bebas.ttf", family: "bebas" }]);
  assert.equal(document.fonts.check("26px bebas"), true);
  // CSS-connected: neither delete nor clear takes it out; its rule leaving does.
  assert.equal(document.fonts.delete(faces[0]), false);
  document.fonts.clear();
  assert.equal(document.fonts.size, 1);
  s.sheet.deleteRule(0);
  await settle();
  assert.equal(document.fonts.size, 0);
});

await test("a <link>'s @font-face resolves its URL against the style sheet's own, and applies its descriptors", async () => {
  const link = document.createElement("link");
  link.setAttribute("rel", "stylesheet");
  link.setAttribute("href", "css/game.css");
  assert.equal(link.sheet, null);
  document.head.appendChild(link);
  const target = element("linked");
  assert.equal(link.sheet.href, "https://game/css/game.css");
  assert.equal(link.sheet.cssRules.length, 2);
  assert.equal(cascadedValue(target, "width"), "7px");
  await settle();
  const face = [...document.fonts].find((f) => f.family === "Pixel");
  assert.ok(face, "the face is in document.fonts");
  assert.equal(face.weight, "bold");
  await face.loaded;
  assert.deepEqual(registered, [{ path: "css/fonts/pixel.woff2", family: "Pixel" }]);
  document.head.removeChild(link);
  document.body.removeChild(target);
  await settle();
  assert.equal([...document.fonts].some((f) => f.family === "Pixel"), false, "the link left: its face did too");
});

await test("a font that cannot be loaded is an error face, and document.fonts says so", async () => {
  const s = style("@font-face { font-family: Gone; src: url(fonts/missing.ttf) } @font-face { font-family: NoSource }");
  const errors = [];
  document.fonts.addEventListener("loadingerror", (event) => errors.push(...event.fontfaces.map((f) => f.family)));
  document.head.appendChild(s);
  await settle();
  await document.fonts.ready;
  assert.deepEqual([...document.fonts].map((f) => [f.family, f.status]), [["Gone", "error"]], "a rule with no src makes no face");
  assert.deepEqual(errors, ["Gone"]);
  document.head.removeChild(s);
  await settle();
});

await test("inserted, deleted and changed rules cascade", () => {
  const target = element("cascade");
  const s = style("#cascade { height: 3px }");
  document.head.appendChild(s);
  const sheet = s.sheet;
  assert.equal(cascadedValue(target, "height"), "3px");
  assert.equal(sheet.insertRule("#cascade { width: 10px }", 1), 1);
  assert.equal(cascadedValue(target, "width"), "10px");
  const rule = sheet.cssRules[1];
  assert.ok(rule instanceof CSSStyleRule);
  assert.equal(rule.selectorText, "#cascade");
  assert.equal(rule.cssText, "#cascade { width: 10px; }");
  rule.style.width = "20px";
  assert.equal(cascadedValue(target, "width"), "20px", "a rule's style is live");
  rule.style.setProperty("height", "9px", "important");
  assert.equal(cascadedValue(target, "height"), "9px");
  rule.selectorText = "#elsewhere";
  assert.equal(cascadedValue(target, "width"), "");
  assert.equal(cascadedValue(target, "height"), "3px");
  sheet.deleteRule(0);
  assert.equal(cascadedValue(target, "height"), "");
  assert.equal(sheet.cssRules.length, 1);
  assert.equal(sheet.addRule("#cascade", "left: 4px"), -1, "the legacy addRule appends");
  assert.equal(sheet.cssRules[1].cssText, "#cascade { left: 4px; }");
  assert.equal(cascadedValue(target, "left"), "4px");
  sheet.removeRule(1);
  assert.equal(cascadedValue(target, "left"), "");
  sheet.disabled = true;
  sheet.insertRule("#cascade { top: 1px }");
  assert.equal(cascadedValue(target, "top"), "", "a disabled sheet applies nothing");
  sheet.disabled = false;
  assert.equal(cascadedValue(target, "top"), "1px");
  document.head.removeChild(s);
  document.body.removeChild(target);
});

await test("new text is a new sheet, without what was inserted; the element's text never changes", () => {
  const target = element("retext");
  const s = style("#retext { width: 1px }");
  document.head.appendChild(s);
  const first = s.sheet;
  first.insertRule("#retext { height: 2px }", 1);
  assert.equal(s.textContent, "#retext { width: 1px }");
  assert.equal(cascadedValue(target, "height"), "2px");
  s.textContent = "#retext { width: 5px }";
  assert.notEqual(s.sheet, first);
  assert.equal(s.sheet.cssRules.length, 1);
  assert.equal(cascadedValue(target, "width"), "5px");
  assert.equal(cascadedValue(target, "height"), "");
  document.head.removeChild(s);
  document.body.removeChild(target);
});

await test("@media rules: nested rules, their media, and insertRule inside them", () => {
  const target = element("media");
  const s = style("@media (max-width: 500px) { #media { width: 1px } } @media (min-width: 501px) { #media { width: 2px } }");
  document.head.appendChild(s);
  const [narrow, wide] = s.sheet.cssRules;
  assert.ok(narrow instanceof CSSMediaRule);
  assert.equal(narrow.media.mediaText, "(max-width: 500px)");
  assert.equal(narrow.conditionText, "(max-width: 500px)");
  assert.ok(narrow.media instanceof MediaList);
  assert.equal(narrow.cssRules[0].parentRule, narrow);
  assert.equal(narrow.cssRules[0].parentStyleSheet, s.sheet);
  assert.equal(cascadedValue(target, "width"), "1px", "the window is 390 wide");
  narrow.insertRule("#media { height: 8px }", 1);
  assert.equal(cascadedValue(target, "height"), "8px");
  assert.equal(narrow.cssText, "@media (max-width: 500px) {\n  #media { width: 1px; }\n  #media { height: 8px; }\n}");
  narrow.media.mediaText = "(min-width: 1000px)";
  assert.equal(cascadedValue(target, "width"), "", "neither holds");
  wide.media.mediaText = "all";
  assert.equal(cascadedValue(target, "width"), "2px");
  assert.equal(s.sheet.media.mediaText, "");
  s.setAttribute("media", "print");
  assert.equal(s.sheet.media.mediaText, "print");
  assert.equal(cascadedValue(target, "width"), "", "the sheet's media is the element's attribute");
  document.head.removeChild(s);
  document.body.removeChild(target);
});

await test("insertRule and deleteRule refuse what the CSSOM refuses", () => {
  const s = style("a { color: red }");
  document.head.appendChild(s);
  const sheet = s.sheet;
  const refuses = (fn, name) => assert.throws(fn, (e) => e.name === name, name);
  refuses(() => sheet.insertRule("b { color: blue }", 2), "IndexSizeError");
  refuses(() => sheet.insertRule("not a rule", 0), "SyntaxError");
  refuses(() => sheet.insertRule("b { } c { }", 0), "SyntaxError");
  refuses(() => sheet.insertRule('@import "x.css";', 1), "HierarchyRequestError");
  refuses(() => sheet.deleteRule(1), "IndexSizeError");
  assert.equal(sheet.insertRule('@import "x.css";', 0), 0, "an @import before every other rule is allowed");
  refuses(() => sheet.insertRule("b { }", 0), "HierarchyRequestError");
  refuses(() => sheet.replaceSync("b { }"), "NotAllowedError");
  assert.equal(sheet.cssRules.length, 2);
  document.head.removeChild(s);
});

await test("at-rules: known ones are kept with their type, unknown ones dropped; comments are not rules", () => {
  const s = style("/* a { } */ @keyframes spin { from { opacity: 0 } to { opacity: 1 } } @nonsense { a { } } @charset \"utf-8\"; b { color: red }");
  document.head.appendChild(s);
  const types = [...s.sheet.cssRules].map((rule) => rule.type);
  assert.deepEqual(types, [7, 2, 1]);
  assert.equal(s.sheet.cssRules[0].cssText, "@keyframes spin { from { opacity: 0 } to { opacity: 1 } }");
  document.head.removeChild(s);
});

await test("constructed sheets apply once adopted, replaced or pushed", async () => {
  const target = element("adopted");
  const sheet = new CSSStyleSheet();
  sheet.replaceSync("#adopted { width: 11px } @import 'dropped.css';");
  assert.equal(sheet.cssRules.length, 1, "a constructed sheet drops @import");
  assert.equal(sheet.ownerNode, null);
  assert.equal(cascadedValue(target, "width"), "", "not adopted yet");
  document.adoptedStyleSheets = [sheet];
  assert.equal(cascadedValue(target, "width"), "11px");
  const second = new CSSStyleSheet({ media: "print" });
  assert.equal(second.media.mediaText, "print");
  await second.replace("#adopted { height: 12px }");
  document.adoptedStyleSheets.push(second);
  assert.equal(cascadedValue(target, "height"), "", "its media does not hold");
  second.media.mediaText = "";
  assert.equal(cascadedValue(target, "height"), "12px");
  const s = style();
  document.head.appendChild(s);
  assert.throws(() => { document.adoptedStyleSheets = [s.sheet]; }, (e) => e.name === "NotAllowedError");
  assert.throws(() => document.adoptedStyleSheets.push(s.sheet), (e) => e.name === "NotAllowedError");
  document.adoptedStyleSheets = [];
  assert.equal(cascadedValue(target, "width"), "");
  assert.equal(document.styleSheets[document.styleSheets.length - 1], s.sheet, "adopted sheets are not in styleSheets");
  document.head.removeChild(s);
  document.body.removeChild(target);
});

if (failed) {
  console.log(`cssom tests: ${failed} failed`);
  process.exit(1);
}
console.log("cssom tests: all passed");
