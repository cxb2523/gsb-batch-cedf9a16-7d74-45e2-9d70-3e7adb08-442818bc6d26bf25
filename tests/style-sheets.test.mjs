// The page's style sheets cascade onto its elements (src/style-sheets.js): a <style>'s text and a <link
// rel="stylesheet">'s file, in document order, their @media blocks while they hold, weighed by !important, the style
// attribute, specificity and order. What the adapter lays out reads the result: a canvas's box, whether it is shown, the
// page's background, getComputedStyle. Unity's default template sizes its canvas only from its style sheet -- a class
// it adds on a phone, `.unity-mobile #unity-canvas { width: 100%; height: 100% }` -- and the canvas stayed at the
// 960 x 600 of its attributes, a third of a phone's screen.
import assert from "node:assert/strict";

const reported = [];
globalThis.reportError = (error) => reported.push(error.message);
const files = {
  "TemplateData/style.css": "body { padding: 0; margin: 0 }\n#unity-container.unity-mobile { position: fixed; width: 100%; height: 100% }\n.unity-mobile #unity-canvas { width: 100%; height: 100%; background: #231F20 }\n",
  "print.css": "#c { width: 10px }",
};
let windowWidth = 390;
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  // As the runtime's canvas keeps attributes: width and height size it, any other is a string of its own.
  createCanvas: () => ({
    width: 390, height: 844, toDataURL: () => "data:,", getContext() { return {}; },
    setAttribute(name, value) {
      const key = String(name).toLowerCase();
      if (key === "width" || key === "height") this[key] = parseInt(value, 10);
      else this["_attr_" + key] = String(value);
    },
    getAttribute(name) {
      const key = String(name).toLowerCase();
      if (key === "width" || key === "height") return this[key];
      const value = this["_attr_" + key];
      return value === undefined ? null : value;
    },
    removeAttribute(name) { delete this["_attr_" + String(name).toLowerCase()]; },
  }),
  getFileSystemManager: () => ({
    readFileSync(path) {
      if (!(path in files)) throw new Error("readFileSync:fail no such file or directory " + path);
      return files[path];
    },
  }),
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
};

await import("../src/index.js");
const { cascadedValue } = await import("../src/style-sheets.js");
const { document } = globalThis;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const css = (text, media) => {
  const style = document.createElement("style");
  if (media) style.setAttribute("media", media);
  style.textContent = text;
  document.head.appendChild(style);
  return style;
};
const canvas = (props = {}) => {
  const c = document.createElement("canvas");   // before DOMContentLoaded: a canvas of the page's own
  Object.assign(c, props);
  return c;
};

// ---- Unity's default template: a linked sheet, and a class added on a phone -----------------------------------------
{
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "TemplateData/style.css";
  const seen = [];
  link.onload = () => seen.push("load");
  document.head.appendChild(link);
  const container = Object.assign(document.createElement("div"), { id: "unity-container" });
  const c = canvas({ id: "unity-canvas", width: 960, height: 600 });
  container.appendChild(c);
  document.body.appendChild(container);
  assert.equal(c.clientWidth, 960, "no class yet: the canvas is its own size");
  c.className = "unity-mobile";
  container.className = "unity-mobile";
  assert.equal(c.clientWidth, 390, "with the class, the sheet's 100% of the window");
  assert.equal(c.clientHeight, 844);
  assert.equal(cascadedValue(c, "backgroundColor"), "#231F20", "background's colour, from the shorthand");
  assert.equal(getComputedStyle(c).width, "390px");
  await settle();
  assert.deepEqual(seen, ["load"], "the link's load fires after it is read");
  container.remove();
  assert.equal(c.clientWidth, 960, "out of the document: no style from a sheet");
  link.remove();
}

// ---- a link that cannot be had fires error ---------------------------------------------------------------------------
{
  const link = document.createElement("link");
  link.setAttribute("rel", "stylesheet");
  link.setAttribute("href", "missing.css");
  const seen = [];
  link.onerror = () => seen.push("error");
  link.onload = () => seen.push("load");
  document.head.appendChild(link);
  await settle();
  assert.deepEqual(seen, ["error"]);
  link.remove();
}

// ---- the cascade: !important, the style attribute, specificity, order ----------------------------------------------
{
  const c = canvas({ id: "c", className: "game", width: 100, height: 100 });
  document.body.appendChild(c);
  const sheet = css(`
    /* a comment with a { brace } and "a string" */
    canvas { width: 10px; height: 20px }
    .game { width: 30px }
    #c { height: 40px }
    canvas.game { width: 50px }
    @font-face { font-family: x; src: url("a{b}.woff") }
    @media (min-width: 1000px) { #c { width: 999px } }
    @media (max-width: 500px) { .game { left: 7px } }
    a:hover, .game { top: 8px }
    body > canvas { margin: 1px 2px 3px 4px }
  `);
  assert.equal(cascadedValue(c, "width"), "50px", "canvas.game (0,1,1) beats .game (0,1,0) and canvas (0,0,1)");
  assert.equal(cascadedValue(c, "height"), "40px", "#c beats canvas");
  assert.equal(cascadedValue(c, "left"), "7px", "a @media block that holds");
  assert.equal(cascadedValue(c, "top"), "8px", "an unsupported selector in the list leaves the rest");
  assert.deepEqual(["marginTop", "marginRight", "marginBottom", "marginLeft"].map((k) => cascadedValue(c, k)), ["1px", "2px", "3px", "4px"]);
  c.style.width = "60px";
  assert.equal(cascadedValue(c, "width"), "60px", "the style attribute over every rule");
  sheet.textContent += " .game { width: 70px !important }";
  assert.equal(cascadedValue(c, "width"), "70px", "an !important rule over the style attribute");
  c.style.setProperty("width", "80px", "important");
  assert.equal(cascadedValue(c, "width"), "80px", "and an !important style attribute over that");
  c.style.removeProperty("width");
  assert.equal(cascadedValue(c, "width"), "70px");
  sheet.textContent = "#c { width: 11px } #c { width: 12px }";
  assert.equal(cascadedValue(c, "width"), "12px", "same specificity: the later");
  assert.equal(cascadedValue(c, "height"), "", "a rewritten sheet's old rules are gone");
  const box = c.getBoundingClientRect();
  assert.equal(box.width, 12, "and the layout reads the cascade");
  assert.equal(box.height, 12, "a width alone keeps the canvas's shape");
  sheet.remove();
  assert.equal(cascadedValue(c, "width"), "");

  // A sheet's own media, and a resize that flips an @media block.
  const narrow = css("#c { width: 25% }", "(max-width: 500px)");
  assert.equal(cascadedValue(c, "width"), "25%");
  windowWidth = 800;
  globalThis.innerWidth = 800;
  assert.equal(cascadedValue(c, "width"), "", "the sheet's media no longer holds");
  windowWidth = 390;
  globalThis.innerWidth = 390;
  narrow.remove();
  c.remove();
}

// ---- var(), inherit, wide keywords, :root ---------------------------------------------------------------------------
{
  const wrap = Object.assign(document.createElement("div"), { id: "wrap" });
  const c = canvas({ id: "v", width: 10, height: 10 });
  wrap.appendChild(c);
  document.body.appendChild(wrap);
  const sheet = css(`
    :root { --size: 33px; --gap: 5px }
    #wrap { left: 9px; --gap: 6px }
    #v { width: var(--size); height: var(--missing, var(--gap)); left: inherit; top: var(--missing); opacity: initial }
  `);
  assert.equal(cascadedValue(c, "width"), "33px", "a custom property inherited from :root");
  assert.equal(cascadedValue(c, "height"), "6px", "the fallback, from the nearest ancestor that sets it");
  assert.equal(cascadedValue(c, "left"), "9px", "inherit: the parent's");
  assert.equal(cascadedValue(c, "top"), "", "a var() with nothing to take is no value");
  assert.equal(cascadedValue(c, "opacity"), "", "initial is no value");
  sheet.remove();
  wrap.remove();
}

// ---- what is shown, and the page's background -----------------------------------------------------------------------
{
  const sheet = css("html { background-color: transparent } body { background: url(x.png) no-repeat rgb(1 2 3 / 50%) } .gone { display: none }");
  assert.equal(cascadedValue(document.body, "backgroundColor"), "rgb(1 2 3 / 50%)", "a slash colour is one component");
  document.body.setAttribute("bgcolor", "green");
  assert.equal(cascadedValue(document.body, "backgroundColor"), "rgb(1 2 3 / 50%)", "a rule beats the bgcolor hint");
  sheet.textContent = ".gone { display: none }";
  assert.equal(cascadedValue(document.body, "backgroundColor"), "green", "the hint when no rule says otherwise");
  document.body.removeAttribute("bgcolor");
  const { shownCanvases } = await import("../src/display.js");
  const c = canvas({ width: 10, height: 10 });
  document.body.appendChild(c);
  assert.ok(shownCanvases(document.documentElement).includes(c));
  c.className = "gone";
  assert.ok(!shownCanvases(document.documentElement).includes(c), "display: none from a sheet hides it");
  c.remove();
  sheet.remove();
}

// ---- innerHTML on a <style> is its text, and a <style> made by markup applies ---------------------------------------
{
  const host = document.createElement("div");
  host.innerHTML = "<style>#m > canvas { width: 3px }</style>";
  const style = host.children[0];
  assert.equal(style.textContent, "#m > canvas { width: 3px }");
  style.innerHTML = "#m > canvas { width: 4px }";
  assert.equal(style.textContent, "#m > canvas { width: 4px }", "CSS, not markup");
  const m = Object.assign(document.createElement("div"), { id: "m" });
  const c = canvas({ width: 10, height: 10 });
  m.appendChild(c);
  document.body.appendChild(host);
  document.body.appendChild(m);
  assert.equal(cascadedValue(c, "width"), "4px");
  host.remove();
  m.remove();
}

// ---- a canvas made from markup: its id, class and style attribute, found and matched --------------------------------
{
  const host = document.createElement("div");
  document.body.appendChild(host);
  host.insertAdjacentHTML("beforeend", '<div class="wrap"><canvas id="from-markup" class="full" width="20" height="10" style="left: 3px"></canvas></div>');
  const c = document.getElementById("from-markup");
  assert.ok(c && c.tagName === "CANVAS", "found by the id its markup gives it");
  assert.equal(c.className, "full");
  assert.equal(c.getAttribute("class"), "full");
  assert.equal(c.getAttribute("id"), "from-markup");
  assert.equal(c.width, 20, "and still sized by its attributes");
  assert.equal(cascadedValue(c, "left"), "3px", "its style attribute is its style");
  const sheet = css(".wrap > .full { width: 50% }");
  assert.equal(c.clientWidth, 195, "a sheet's rule matches it by its class, inside its parent");
  c.removeAttribute("class");
  assert.equal(c.className, "");
  assert.equal(c.clientWidth, 20);
  sheet.remove();
  host.remove();
}

assert.deepEqual(reported, []);
console.log("style-sheets tests: all passed");
