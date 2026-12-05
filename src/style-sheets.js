// Author style sheets: the rules a page's <style> elements and <link rel="stylesheet"> files give its elements, cascaded
// as CSS cascades them, for what the adapter lays out -- the box the composite draws a canvas in and whether it is shown
// (layout.js, display.js), the background behind the page (display.js), and getComputedStyle.
//
// A page sizes its game canvas from its style sheet as often as from script. Unity's default template gives the canvas
// `.unity-mobile #unity-canvas { width: 100%; height: 100% }` and adds the class only on a phone: in a phone's browser
// the canvas fills the screen, and on Migo, with no style sheet read, it stayed at the 960 x 600 its attributes give it.
//
// What is read:
//   - each <style> element's text, and each <link rel="stylesheet">'s file from the package (element.js reads it as it
//     reads a script's), with its `media`, in document order, while the element is in the document;
//   - each sheet's rules as the CSSOM holds them (cssom.js), with what script inserted, deleted or changed through it,
//     and the constructed sheets of `document.adoptedStyleSheets` after the document's; a sheet `disabled` applies no
//     rule;
//   - style rules at the top level and inside @media blocks, a block applying while matchMedia says its condition holds;
//     @font-face rules load the fonts they name (below); every other at-rule (@keyframes, @supports, @import, ...) is
//     passed over;
//   - selectors as query.js parses them. One it does not support (`a:hover`, `p::before`, `h1 + p`) selects nothing --
//     the adapter's elements are never hovered and generate no content -- and the rest of its list still does;
//   - the cascade: !important over normal; then the style attribute over every rule; then specificity; then order.
//     body's `bgcolor` is a presentational hint, below every rule. `margin`, `padding` and `inset` are expanded into
//     their sides, `background` into the `background-color` it sets (transparent when it names no colour); `var()`
//     takes the custom property the element has or inherits; `inherit` is the parent's value; `initial` is no value,
//     and so are `unset`, `revert` and `revert-layer` but on an inherited property, where they are `inherit`.
// An element not in the document has its style attribute alone, as a browser gives it no style from a sheet.
//
// @font-face. Each rule in a sheet that applies -- in the document or adopted, not disabled, its media and every @media
// around it holding -- with a `font-family` and a `src` is a FontFace in `document.fonts`, its URLs resolved against the
// sheet's (a <link>'s file, else the document's base), and is loaded at once: a browser loads such a face when text
// first needs it, but the runtime has no layout to ask, and a canvas draws text in a family only once it is registered.
// So `document.fonts.status` is "loading" from the moment the rule applies, and `document.fonts.ready` waits for it. A
// rule that stops applying takes its face out of the set (the runtime keeps the font registered); like a browser's,
// such a face is CSS-connected, and `document.fonts.delete` and `clear` leave it alone.

import { matchesSelectorChain } from "./query.js";
import { keyOf, nameOf, parseDeclarations } from "./css-style.js";
import {
  CSSFontFaceRule, CSSMediaRule, CSSStyleRule, StyleSheetList, adoptedSheets, onStyleSheetEdit,
  ownedSheet, splitTopLevel,
} from "./cssom.js";
import { FontFace, sourceUrls } from "./font-face.js";
import { documentBaseURI } from "./origin.js";

// Moves whenever something a cascade depends on may have changed -- the tree, an attribute, a style sheet's text --
// and with it every cached cascade is stale. An element's own id and classes, which a page sets as properties, are
// part of each cascade's key instead (signatureOf).
let version = 0;

export function styleSheetsChanged() {
  version++;
  queueFontFaces();
}

onStyleSheetEdit(styleSheetsChanged);

// ---- parsing --------------------------------------------------------------------------------------------------------

// The colours CSS names, and `transparent` and `currentcolor`: how the colour in a `background` shorthand is told from
// its images, positions and sizes.
const NAMED_COLOURS = new Set(("aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue " +
  "blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan " +
  "darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon " +
  "darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey " +
  "dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey " +
  "honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral " +
  "lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue " +
  "lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine " +
  "mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred " +
  "midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid " +
  "palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple " +
  "red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray " +
  "slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen " +
  "transparent currentcolor").split(" "));

const isColour = (token) => /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(token)
  || /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i.test(token)
  || NAMED_COLOURS.has(token.toLowerCase());

const WIDE_KEYWORDS = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);

/// A block's declarations as the cascade keeps them, [{ key, value, important }], shorthands the layout reads expanded.
function declarationsOf(text) {
  const out = [];
  for (const [name, value, priority] of parseDeclarations(text)) {
    const important = priority === "important";
    const lower = name.toLowerCase();
    const push = (cssName, v) => out.push({ key: keyOf(cssName), value: v, important });
    if (name.startsWith("--")) {
      out.push({ key: name, value, important });
    } else if (lower === "margin" || lower === "padding" || lower === "inset") {
      const [top, right = top, bottom = top, left = right] = splitTopLevel(value, " ");
      if (top === undefined) continue;
      const side = (s) => (lower === "inset" ? s : `${lower}-${s}`);
      push(side("top"), top);
      push(side("right"), right);
      push(side("bottom"), bottom);
      push(side("left"), left);
      push(lower, value);
    } else if (lower === "background") {
      const wide = WIDE_KEYWORDS.has(value.trim().toLowerCase());
      // Its components, split at the spaces and the `/` (position / size) outside functions: `rgb(0 0 0 / 50%)` is one.
      const components = splitTopLevel(value, " ").flatMap((part) => splitTopLevel(part, "/"));
      const colour = wide ? value.trim() : components.filter(isColour).pop() || "transparent";
      push("background-color", colour);
      push(lower, value);
    } else {
      push(lower, value);
    }
  }
  return out;
}

// ---- the document's style sheets ------------------------------------------------------------------------------------

const attributeOrProperty = (element, name) => {
  const value = typeof element.getAttribute === "function" ? element.getAttribute(name) : null;
  if (value !== null && value !== undefined) return String(value);
  const property = element[name];
  return typeof property === "string" ? property : null;
};

/// Whether a <link> is a style sheet's: `rel` naming `stylesheet` and not `alternate`.
export function isStyleSheetLink(element) {
  const rel = (attributeOrProperty(element, "rel") || "").toLowerCase().split(/\s+/);
  return rel.includes("stylesheet") && !rel.includes("alternate");
}

/// A <style>'s text: its text children's.
export function styleText(element) {
  let text = "";
  for (const child of element.children || []) if (child && child.nodeType === 3) text += String(child.textContent ?? "");
  return text;
}

const owned = new WeakMap();   // owner element -> its CSSStyleSheet

/// A <style>'s or a style sheet <link>'s sheet, made from its text: the same sheet while the text is the same (so what
/// script inserted stays), a new one for new text. null for a <link> whose file has not been read, or could not be.
function sheetOf(owner) {
  const isStyle = owner.tagName === "STYLE";
  const text = isStyle ? styleText(owner) : owner._styleSheetText;
  if (typeof text !== "string") return null;
  let href = null;
  if (!isStyle) {
    try { href = new URL(String(owner._styleSheetHref), documentBaseURI()).href; } catch (_) { href = String(owner._styleSheetHref); }
  }
  let sheet = owned.get(owner);
  if (!sheet || sheet._source !== text || sheet._href !== href) {
    sheet = ownedSheet(owner, text, href);
    owned.set(owner, sheet);
  }
  return sheet;
}

/// An element's `sheet`: its CSSStyleSheet while it is in the document, else null.
export function sheetFor(owner) {
  const doc = globalThis.document;
  if (!doc || typeof doc.contains !== "function" || !doc.contains(owner)) return null;
  if (owner.tagName === "LINK" && !isStyleSheetLink(owner)) return null;
  return sheetOf(owner);
}

let sheetsAt = -1;
let sheets = [];

/// `document.styleSheets`: the document's sheets, disabled ones too, in document order.
export const styleSheetList = new StyleSheetList(() => documentSheets());

/// `document.adoptedStyleSheets`.
export const adopted = adoptedSheets(styleSheetsChanged);

/// The style sheets of the document, in document order: each <style> and style sheet <link> in it with a sheet.
function documentSheets() {
  if (sheetsAt === version) return sheets;
  sheets = [];
  const root = globalThis.document && globalThis.document.documentElement;
  const visit = (node, depth) => {
    const children = node.children || [];
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child || child.nodeType === 3) continue;
      if (child.tagName === "STYLE" || (child.tagName === "LINK" && isStyleSheetLink(child))) {
        const sheet = sheetOf(child);
        if (sheet) sheets.push(sheet);
      }
      if (depth < 256) visit(child, depth + 1);
    }
  };
  if (root) visit(root, 0);
  sheetsAt = version;
  return sheets;
}

/// Every sheet that may apply, in cascade order: the document's, then the adopted.
function appliedSheets() {
  return [...documentSheets(), ...adopted.get()];
}

const flattened = new WeakMap();   // sheet -> { edits, rules }

/// A sheet's style rules as the cascade weighs them, [{ selectors, declarations, media: [condition] }], in order.
function rulesOf(sheet) {
  const cached = flattened.get(sheet);
  if (cached && cached.edits === sheet._edits) return cached.rules;
  const rules = [];
  const walk = (list, media) => {
    for (const rule of list) {
      if (rule instanceof CSSStyleRule) {
        if (rule._selectors.length) rules.push({ selectors: rule._selectors, declarations: declarationsOf(rule.style.cssText), media });
      } else if (rule instanceof CSSMediaRule) {
        walk(rule._rules, [...media, rule.conditionText]);
      }
    }
  };
  walk(sheet._rules, []);
  flattened.set(sheet, { edits: sheet._edits, rules });
  return rules;
}

let mediaAt = "";
const mediaAnswers = new Map();

function mediaHolds(condition) {
  if (!condition || condition.trim() === "" || condition.trim().toLowerCase() === "all") return true;
  if (typeof globalThis.matchMedia !== "function") return true;
  const at = viewport();
  if (at !== mediaAt) { mediaAnswers.clear(); mediaAt = at; }
  let answer = mediaAnswers.get(condition);
  if (answer === undefined) {
    answer = !!globalThis.matchMedia(condition).matches;
    mediaAnswers.set(condition, answer);
  }
  return answer;
}

const viewport = () => `${globalThis.innerWidth}x${globalThis.innerHeight}@${globalThis.devicePixelRatio}`;

// ---- the cascade ----------------------------------------------------------------------------------------------------

/// What selectors see of the element and its ancestors, as a key; null when it is not in the document.
function signatureOf(element) {
  const root = globalThis.document && globalThis.document.documentElement;
  let signature = "";
  let node = element;
  for (let depth = 0; node && depth < 256; depth++) {
    signature += `${node.tagName || ""}#${node.id || ""}.${node.className || ""}|`;
    if (node === root) return signature;
    node = node.parentNode;
  }
  return null;
}

const NOTHING = { normal: new Map(), important: new Map() };
const cascades = new WeakMap();   // element -> { key, normal, important }

/// What the style sheets (and presentational hints) declare for an element: its normal and its !important values,
/// each the winner of the cascade among them.
function declaredFor(element) {
  if (!element || typeof element !== "object") return NOTHING;
  const signature = signatureOf(element);
  if (signature === null) return NOTHING;
  const key = `${version}|${viewport()}|${signature}`;
  const cached = cascades.get(element);
  if (cached && cached.key === key) return cached;
  const matched = [];
  let order = 0;
  for (const sheet of appliedSheets()) {
    const applies = !sheet.disabled && mediaHolds(sheet.media.mediaText);
    for (const rule of rulesOf(sheet)) {
      const at = order++;
      if (!applies || !rule.media.every(mediaHolds)) continue;
      let best = -1;
      for (const { chain, specificity } of rule.selectors) {
        if (specificity > best && matchesSelectorChain(element, chain)) best = specificity;
      }
      if (best >= 0) matched.push({ specificity: best, order: at, declarations: rule.declarations });
    }
  }
  matched.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
  const normal = new Map();
  const important = new Map();
  // body's bgcolor: a presentational hint, which every author rule overrides.
  if (element.tagName === "BODY" && typeof element.getAttribute === "function") {
    const bgcolor = element.getAttribute("bgcolor");
    if (bgcolor) normal.set("backgroundColor", bgcolor);
  }
  for (const { declarations } of matched) {
    for (const { key: property, value, important: isImportant } of declarations) (isImportant ? important : normal).set(property, value);
  }
  const entry = { key, normal, important };
  cascades.set(element, entry);
  return entry;
}

const INHERITED = new Set(["visibility", "color", "cursor", "direction", "fontFamily", "fontSize", "fontStyle", "fontVariant",
  "fontWeight", "letterSpacing", "lineHeight", "textAlign", "textIndent", "textTransform", "whiteSpace", "wordSpacing"]);

/// The cascade's winner for one property, before `var()` and the wide keywords: "" when nothing declares it.
function specified(element, key) {
  const style = element && element.style;
  const own = style ? style[key] : undefined;
  const hasOwn = (typeof own === "string" && own !== "") || typeof own === "number";
  if (hasOwn && typeof style.getPropertyPriority === "function" && style.getPropertyPriority(nameOf(key)) === "important") return own;
  const declared = declaredFor(element);
  if (declared.important.has(key)) return declared.important.get(key);
  if (hasOwn) return own;
  return declared.normal.has(key) ? declared.normal.get(key) : "";
}

/// A custom property's value for an element: its own, else its parent's -- custom properties inherit.
function customProperty(element, name, depth) {
  for (let node = element; node && depth < 64; node = node.parentNode, depth++) {
    const value = specified(node, name);
    if (value !== "") return resolve(node, name, value, depth + 1);
  }
  return "";
}

/// `var(--name, fallback)` substituted, a value of none of its custom properties being invalid (""), as CSS has it.
function substitute(element, value, depth) {
  let out = "";
  let i = 0;
  while (i < value.length) {
    const at = value.indexOf("var(", i);
    if (at === -1) { out += value.slice(i); break; }
    out += value.slice(i, at);
    let close = at + 4;
    for (let level = 1; close < value.length; close++) {
      if (value[close] === "(") level++;
      else if (value[close] === ")" && --level === 0) break;
    }
    const inner = value.slice(at + 4, close);
    const comma = inner.indexOf(",");
    const name = (comma === -1 ? inner : inner.slice(0, comma)).trim();
    let replacement = customProperty(element, name, depth + 1);
    if (replacement === "" && comma !== -1) replacement = substitute(element, inner.slice(comma + 1).trim(), depth + 1);
    if (replacement === "") return "";
    out += replacement;
    i = close + 1;
  }
  return out;
}

function resolve(element, key, value, depth) {
  if (typeof value !== "string" || depth > 64) return value;
  const keyword = value.trim().toLowerCase();
  if (keyword === "inherit" || (INHERITED.has(key) && (keyword === "unset" || keyword === "revert" || keyword === "revert-layer"))) {
    return element.parentNode ? resolve(element.parentNode, key, specified(element.parentNode, key), depth + 1) : "";
  }
  if (WIDE_KEYWORDS.has(keyword)) return "";
  return value.includes("var(") ? substitute(element, value, depth) : value;
}

/// The cascaded value of a property (camel-cased, as `element.style` keeps it) for an element: its style attribute and the
/// document's style sheets, weighed as CSS weighs them. "" when nothing gives it one.
export function cascadedValue(element, key) {
  if (!element || typeof element !== "object") return "";
  return resolve(element, key, specified(element, key), 0);
}

/// Every property the cascade gives an element a value for, with that value.
export function cascadedStyle(element) {
  const out = {};
  if (!element || typeof element !== "object") return out;
  const declared = declaredFor(element);
  const keys = new Set([...declared.normal.keys(), ...declared.important.keys()]);
  const style = element.style;
  if (style && typeof style === "object") {
    for (const key of Object.keys(style)) {
      const v = style[key];
      if ((typeof v === "string" && v !== "") || typeof v === "number") keys.add(key);
    }
  }
  for (const key of keys) {
    const value = cascadedValue(element, key);
    if (value !== "") out[key] = value;
  }
  return out;
}

// ---- @font-face -----------------------------------------------------------------------------------------------------

const cssFaces = new Map();   // CSSFontFaceRule -> { key, face }
let fontFacesQueued = false;

// The fonts are looked at once for all the changes one task makes. A sheet is parsed when something first asks for it
// (sheetOf): a page that declares its font in a <style> and never reads that sheet -- OpenFL's Pirate Pig, most pages --
// has no rule parsed until this asks, so whether one was parsed yet says nothing about whether a sheet holds one.
function queueFontFaces() {
  if (fontFacesQueued) return;
  fontFacesQueued = true;
  queueMicrotask(() => {
    fontFacesQueued = false;
    fontFacesNow();
  });
}

const DESCRIPTORS = {
  style: "font-style", weight: "font-weight", stretch: "font-stretch", unicodeRange: "unicode-range",
  variant: "font-variant", featureSettings: "font-feature-settings", variationSettings: "font-variation-settings",
  display: "font-display", ascentOverride: "ascent-override", descentOverride: "descent-override",
  lineGapOverride: "line-gap-override",
};

/// A rule's FontFace: its family, its `src` with each URL resolved against `base`, its descriptors. null without a
/// family or a source, as such a rule makes no face.
function faceOf(rule, base) {
  const family = rule.style.getPropertyValue("font-family");
  const src = rule.style.getPropertyValue("src");
  const urls = family && src ? sourceUrls(src) : null;
  if (!urls) return null;
  const resolved = urls.map((url) => {
    if (/^(?:data|blob):/i.test(url)) return url;
    try { return new URL(url, base).href; } catch (_) { return url; }
  });
  const descriptors = {};
  for (const [key, name] of Object.entries(DESCRIPTORS)) {
    const value = rule.style.getPropertyValue(name);
    if (value !== "") descriptors[key] = value;
  }
  const source = resolved.length ? resolved.map((url) => `url(${JSON.stringify(url)})`).join(", ") : src;
  return new FontFace(family, source, descriptors);
}

const fontFaceLists = new WeakMap();   // sheet -> { edits, faces }

/// A sheet's @font-face rules, each with the conditions of the @media blocks around it ([{ rule, media }]), kept until
/// the sheet is edited: looking at the fonts after every change of the tree reads a list, not every rule of every sheet.
function fontFaceRulesOf(sheet) {
  const cached = fontFaceLists.get(sheet);
  if (cached && cached.edits === sheet._edits) return cached.faces;
  const faces = [];
  const walk = (list, media) => {
    for (const rule of list) {
      if (rule instanceof CSSFontFaceRule) faces.push({ rule, media });
      else if (rule instanceof CSSMediaRule) walk(rule._rules, [...media, rule.conditionText]);
    }
  };
  walk(sheet._rules, []);
  fontFaceLists.set(sheet, { edits: sheet._edits, faces });
  return faces;
}

/// Bring document.fonts in line with the @font-face rules that apply now.
export function fontFacesNow() {
  const fonts = globalThis.document && globalThis.document.fonts;
  if (!fonts || typeof fonts._addConnected !== "function") return;
  const live = new Map();   // rule -> base URL
  for (const sheet of appliedSheets()) {
    if (sheet.disabled || !mediaHolds(sheet.media.mediaText)) continue;
    const base = sheet.href || documentBaseURI();
    for (const { rule, media } of fontFaceRulesOf(sheet)) {
      if (media.every(mediaHolds)) live.set(rule, base);
    }
  }
  const keyOfRule = (rule) => `${live.get(rule)}|${rule.style.cssText}`;
  for (const [rule, entry] of cssFaces) {
    if (live.has(rule) && entry.key === keyOfRule(rule)) continue;
    if (entry.face) fonts._removeConnected(entry.face);
    cssFaces.delete(rule);
  }
  for (const rule of live.keys()) {
    if (cssFaces.has(rule)) continue;
    const face = faceOf(rule, live.get(rule));
    cssFaces.set(rule, { key: keyOfRule(rule), face });
    if (!face) continue;
    fonts._addConnected(face);
    face.load().catch(() => { /* status "error" and loadingerror say it */ });
  }
}
