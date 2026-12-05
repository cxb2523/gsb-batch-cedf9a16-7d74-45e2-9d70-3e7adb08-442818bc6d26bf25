// The CSS Object Model of the page's style sheets: a <style>'s and a style sheet <link>'s `sheet`, its `cssRules`,
// `insertRule` and `deleteRule`, `document.styleSheets`, constructed sheets (`new CSSStyleSheet()`, `replaceSync`) and
// `document.adoptedStyleSheets`. style-sheets.js cascades the rules and loads the fonts their @font-face rules name.
//
// A page adds a font from script as often as from its markup: Phaser's own games make a <style>, append it to <head> and
// `element.sheet.insertRule('@font-face { font-family: "bebas"; src: url("assets/fonts/ttf/bebas.ttf") }', 0)`. With no
// `sheet` the scene's init threw "Cannot read properties of undefined (reading 'insertRule')" and nothing was drawn.
//
// What a sheet holds is what CSS Syntax parses out of its text, in order:
//   style rules        CSSStyleRule: `selectorText` (a selector query.js does not support selects nothing, and stays in
//                      the text) and `style`, a CSSStyleDeclaration whose every change re-cascades
//   @media             CSSMediaRule: `media`, `conditionText`, its own `cssRules`, `insertRule`, `deleteRule`
//   @font-face         CSSFontFaceRule: `style` holds its descriptors
//   other known rules  @import, @keyframes, @supports, @page, @namespace, @layer, @container, @property,
//                      @counter-style, @font-feature-values, @charset: a CSSRule of the specification's `type`, its
//                      text kept as written and its insides not modelled (an @import is not followed, @supports and
//                      @container blocks do not apply)
//   anything else      dropped, as a browser drops an at-rule it does not know
// A sheet's text is read once, when the sheet is made: `insertRule` changes the sheet and not the element's text, and
// new text (a <style>'s `textContent`, a <link>'s new file) makes a new sheet, as in a browser.

import DOMException from "./dom-exception.js";
import { parse as parseSelector, specificityOf } from "./query.js";
import { CSSStyleDeclaration, parseDeclarations } from "./css-style.js";

// ---- notification ---------------------------------------------------------------------------------------------------

let editListener = () => {};

/// style-sheets.js hears every edit of a sheet here, to drop its cascades and look at the fonts again.
export function onStyleSheetEdit(listener) {
  editListener = listener;
}

function edited(sheet) {
  if (sheet) sheet._edits++;
  editListener(sheet);
}

// ---- text -----------------------------------------------------------------------------------------------------------

/// The text without its comments; a "/*" inside a string is the string's.
export function withoutComments(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "\"" || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      out += " ";
      i = end === -1 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/// From `from`, the first `{`, `;` or `}` outside strings, parentheses and brackets: [index, char], or [-1, ""].
function nextStop(text, from) {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === "\"" || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      i = j;
    } else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (c === "{" || c === ";" || c === "}")) return [i, c];
  }
  return [-1, ""];
}

/// The index of the `}` that closes the block opened at `open`, or the end of the text for one never closed.
function blockEnd(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "\"" || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === "\\" ? 2 : 1;
      i = j;
    } else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return text.length;
}

/// `text` split at `separator` where it is outside strings, parentheses and brackets.
export function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
    if (c === "\"" || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (separator === " " ? /\s/.test(c) : c === separator)) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/// A selector list as the cascade matches it, [{ chain, specificity }]: a selector query.js does not support selects
/// nothing, and the rest of the list still does.
function selectorsOf(text) {
  const selectors = [];
  for (const selector of splitTopLevel(text, ",")) {
    let chains;
    try { chains = parseSelector(selector); } catch (_) { continue; }
    for (const chain of chains) selectors.push({ chain, specificity: specificityOf(chain) });
  }
  return selectors;
}

// ---- lists ----------------------------------------------------------------------------------------------------------

const INDEX = /^(?:0|[1-9]\d*)$/;

// A live list read by index (`list[0]`), as an indexed WebIDL interface is: `items` gives what it holds now.
function indexed(list, items) {
  return new Proxy(list, {
    get(target, key) {
      if (typeof key === "string" && INDEX.test(key)) return items()[Number(key)];
      return Reflect.get(target, key, target);
    },
    has(target, key) {
      if (typeof key === "string" && INDEX.test(key)) return Number(key) < items().length;
      return Reflect.has(target, key);
    },
  });
}

export class CSSRuleList {
  constructor(rules) {
    this._rules = rules;
    return indexed(this, () => this._rules);
  }

  get length() { return this._rules.length; }
  item(index) { return this._rules[index >>> 0] ?? null; }
  *[Symbol.iterator]() { yield* this._rules; }
  get [Symbol.toStringTag]() { return "CSSRuleList"; }
}

export class StyleSheetList {
  constructor(sheets) {
    this._sheets = sheets;
    return indexed(this, () => this._sheets());
  }

  get length() { return this._sheets().length; }
  item(index) { return this._sheets()[index >>> 0] ?? null; }
  *[Symbol.iterator]() { yield* this._sheets(); }
  get [Symbol.toStringTag]() { return "StyleSheetList"; }
}

/// A media query list: what a sheet's `media` and an @media rule's `media` are.
export class MediaList {
  constructor(get, set) {
    this._get = get;
    this._set = set;
  }

  get mediaText() { return this._get(); }
  set mediaText(value) { this._set(value === null || value === undefined ? "" : String(value).trim()); }
  get length() { return splitTopLevel(this._get(), ",").length; }
  item(index) { return splitTopLevel(this._get(), ",")[index >>> 0] ?? null; }

  appendMedium(medium) {
    const list = splitTopLevel(this._get(), ",");
    const text = String(medium).trim();
    if (text !== "" && !list.includes(text)) this._set([...list, text].join(", "));
  }

  deleteMedium(medium) {
    const list = splitTopLevel(this._get(), ",");
    const at = list.indexOf(String(medium).trim());
    if (at === -1) throw new DOMException(`Failed to execute 'deleteMedium' on 'MediaList': Failed to delete '${medium}'.`, "NotFoundError");
    list.splice(at, 1);
    this._set(list.join(", "));
  }

  toString() { return this._get(); }
  get [Symbol.toStringTag]() { return "MediaList"; }
}

// ---- rules ----------------------------------------------------------------------------------------------------------

const TYPES = {
  STYLE_RULE: 1, CHARSET_RULE: 2, IMPORT_RULE: 3, MEDIA_RULE: 4, FONT_FACE_RULE: 5, PAGE_RULE: 6, KEYFRAMES_RULE: 7,
  KEYFRAME_RULE: 8, MARGIN_RULE: 9, NAMESPACE_RULE: 10, COUNTER_STYLE_RULE: 11, SUPPORTS_RULE: 12,
  FONT_FEATURE_VALUES_RULE: 14,
};

/// The sheet a rule is in, through the rules it is nested in.
function sheetOfRule(rule) {
  let node = rule;
  while (node && node._parentRule) node = node._parentRule;
  return node ? node._parentStyleSheet : null;
}

function adopt(rules, sheet, parentRule) {
  for (const rule of rules) {
    rule._parentStyleSheet = sheet;
    rule._parentRule = parentRule;
    if (rule._rules) adopt(rule._rules, sheet, rule);
  }
}

export class CSSRule {
  constructor() {
    this._parentRule = null;
    this._parentStyleSheet = null;
  }

  get type() { return 0; }
  get cssText() { return ""; }
  set cssText(_) { /* setting a rule's text does nothing (CSSOM 6.4.2) */ }
  get parentRule() { return this._parentRule; }
  get parentStyleSheet() { return this._parentStyleSheet; }
}
for (const [name, value] of Object.entries(TYPES)) {
  Object.defineProperty(CSSRule, name, { value, enumerable: true });
  Object.defineProperty(CSSRule.prototype, name, { value, enumerable: true });
}

// A rule's declarations, whose every change is an edit of the sheet the rule is in.
function watchedStyle(rule, text) {
  let quiet = true;
  const style = new CSSStyleDeclaration();
  const proxy = new Proxy(style, {
    set(target, key, value, receiver) {
      const ok = Reflect.set(target, key, value, receiver);
      if (!quiet) edited(sheetOfRule(rule));
      return ok;
    },
    deleteProperty(target, key) {
      const ok = Reflect.deleteProperty(target, key);
      if (!quiet) edited(sheetOfRule(rule));
      return ok;
    },
  });
  for (const [name, value, priority] of parseDeclarations(text)) proxy.setProperty(name, value, priority);
  quiet = false;
  return proxy;
}

const block = (declarations) => (declarations ? `{ ${declarations} }` : "{ }");

export class CSSStyleRule extends CSSRule {
  constructor(selectorText, declarations) {
    super();
    this._selectorText = selectorText;
    this._selectors = selectorsOf(selectorText);
    this._style = watchedStyle(this, declarations);
  }

  get type() { return TYPES.STYLE_RULE; }
  get selectorText() { return this._selectorText; }

  set selectorText(value) {
    const text = String(value).trim();
    if (text === "") return;   // a selector that does not parse leaves the rule as it was
    this._selectorText = text;
    this._selectors = selectorsOf(text);
    edited(sheetOfRule(this));
  }

  get style() { return this._style; }
  set style(value) { this._style.cssText = value; }
  get cssText() { return `${this._selectorText} ${block(this._style.cssText)}`; }
}

export class CSSFontFaceRule extends CSSRule {
  constructor(declarations) {
    super();
    this._style = watchedStyle(this, declarations);
  }

  get type() { return TYPES.FONT_FACE_RULE; }
  get style() { return this._style; }
  get cssText() { return `@font-face ${block(this._style.cssText)}`; }
}

function insertRuleInto(owner, rules, text, index, inSheet) {
  const at = index >>> 0;
  const where = owner instanceof CSSStyleSheet ? "CSSStyleSheet" : owner.constructor.name;
  if (at > rules.length) {
    throw new DOMException(`Failed to execute 'insertRule' on '${where}': The index provided (${at}) is larger than the maximum index (${rules.length}).`, "IndexSizeError");
  }
  const parsed = parseRules(withoutComments(String(text)));
  if (parsed.length !== 1) {
    throw new DOMException(`Failed to execute 'insertRule' on '${where}': Failed to parse the rule '${text}'.`, "SyntaxError");
  }
  const [rule] = parsed;
  const isImport = rule.type === TYPES.IMPORT_RULE;
  // @import (and @charset) come before every other rule of a sheet, and an @import is in no group (CSSOM 6.4.1).
  if (isImport && (!inSheet || rules.slice(0, at).some((r) => r.type !== TYPES.IMPORT_RULE && r.type !== TYPES.CHARSET_RULE))) {
    throw new DOMException(`Failed to execute 'insertRule' on '${where}': Failed to insert the rule.`, "HierarchyRequestError");
  }
  if (!isImport && rules.slice(at).some((r) => r.type === TYPES.IMPORT_RULE)) {
    throw new DOMException(`Failed to execute 'insertRule' on '${where}': Failed to insert the rule.`, "HierarchyRequestError");
  }
  rules.splice(at, 0, rule);
  const sheet = inSheet ? owner : sheetOfRule(owner);
  adopt([rule], sheet, inSheet ? null : owner);
  edited(sheet);
  return at;
}

function deleteRuleFrom(owner, rules, index, inSheet) {
  const at = index >>> 0;
  if (at >= rules.length) {
    const where = inSheet ? "CSSStyleSheet" : owner.constructor.name;
    throw new DOMException(`Failed to execute 'deleteRule' on '${where}': The index provided (${at}) is larger than the maximum index (${Math.max(0, rules.length - 1)}).`, "IndexSizeError");
  }
  const [rule] = rules.splice(at, 1);
  const sheet = inSheet ? owner : sheetOfRule(owner);
  adopt([rule], null, null);
  edited(sheet);
}

export class CSSGroupingRule extends CSSRule {
  constructor(rules) {
    super();
    this._rules = rules;
    this._list = new CSSRuleList(rules);
  }

  get cssRules() { return this._list; }
  insertRule(rule, index = 0) { return insertRuleInto(this, this._rules, rule, index, false); }
  deleteRule(index) { deleteRuleFrom(this, this._rules, index, false); }
}

export class CSSMediaRule extends CSSGroupingRule {
  constructor(condition, rules) {
    super(rules);
    this._condition = condition;
    this._media = new MediaList(() => this._condition, (text) => {
      this._condition = text;
      edited(sheetOfRule(this));
    });
  }

  get type() { return TYPES.MEDIA_RULE; }
  get media() { return this._media; }
  set media(value) { this._media.mediaText = value; }
  get conditionText() { return this._condition; }
  get cssText() { return `@media ${this._condition} {\n${this._rules.map((rule) => "  " + rule.cssText).join("\n")}\n}`; }
}

// The at-rules whose insides are not modelled, with the type CSSOM gives each; any other at-rule is dropped.
const KEPT_AT_RULES = {
  import: TYPES.IMPORT_RULE, charset: TYPES.CHARSET_RULE, namespace: TYPES.NAMESPACE_RULE, page: TYPES.PAGE_RULE,
  keyframes: TYPES.KEYFRAMES_RULE, "-webkit-keyframes": TYPES.KEYFRAMES_RULE, supports: TYPES.SUPPORTS_RULE,
  "counter-style": TYPES.COUNTER_STYLE_RULE, "font-feature-values": TYPES.FONT_FEATURE_VALUES_RULE,
  layer: 0, container: 0, property: 0, "font-palette-values": 0, "starting-style": 0, scope: 0,
};

class CSSKeptRule extends CSSRule {
  constructor(type, text) {
    super();
    this._type = type;
    this._text = text;
  }

  get type() { return this._type; }
  get cssText() { return this._text; }
}

/// A sheet's rules (or a group's), from text without comments.
function parseRules(source) {
  const rules = [];
  let i = 0;
  while (i < source.length) {
    const [stop, c] = nextStop(source, i);
    const prelude = source.slice(i, stop === -1 ? source.length : stop).trim();
    if (stop === -1 || c !== "{") {
      // A statement at-rule (@import, @charset, @namespace, @layer a, b;) or a stray `}` / `;`.
      const at = /^@([-a-zA-Z]+)/.exec(prelude);
      if (at && at[1].toLowerCase() in KEPT_AT_RULES && (c === ";" || stop === -1)) {
        rules.push(new CSSKeptRule(KEPT_AT_RULES[at[1].toLowerCase()], prelude + ";"));
      }
      if (stop === -1) break;
      i = stop + 1;
      continue;
    }
    const end = blockEnd(source, stop);
    const body = source.slice(stop + 1, end);
    i = end + 1;
    if (prelude.startsWith("@")) {
      const at = /^@([-a-zA-Z]+)\s*([\s\S]*)$/.exec(prelude);
      const name = at ? at[1].toLowerCase() : "";
      if (name === "media") {
        const rule = new CSSMediaRule(at[2].trim(), parseRules(body));
        adopt(rule._rules, null, rule);
        rules.push(rule);
      } else if (name === "font-face") {
        rules.push(new CSSFontFaceRule(body));
      } else if (name in KEPT_AT_RULES) {
        rules.push(new CSSKeptRule(KEPT_AT_RULES[name], `${prelude} {${body}}`));
      }
      continue;
    }
    if (prelude !== "") rules.push(new CSSStyleRule(prelude, body));
  }
  return rules;
}

// ---- sheets ---------------------------------------------------------------------------------------------------------

export class StyleSheet {
  get type() { return "text/css"; }
}

export class CSSStyleSheet extends StyleSheet {
  constructor(options = {}) {
    super();
    const init = options === null || options === undefined ? {} : options;
    this._owner = null;
    this._href = null;
    this._constructed = true;
    this._source = "";
    this._rules = [];
    this._list = new CSSRuleList(this._rules);
    this._edits = 0;
    this._disabled = !!init.disabled;
    const media = init.media;
    let mediaText = media instanceof MediaList ? media.mediaText : media === undefined ? "" : String(media);
    this._media = new MediaList(() => mediaText, (text) => {
      mediaText = text;
      edited(this);
    });
  }

  get href() { return this._href; }
  get ownerNode() { return this._owner; }
  get ownerRule() { return null; }
  get parentStyleSheet() { return null; }

  get title() {
    const title = this._owner && typeof this._owner.getAttribute === "function" ? this._owner.getAttribute("title") : null;
    return title === null || title === undefined || title === "" ? null : String(title);
  }

  get media() { return this._media; }
  set media(value) { this._media.mediaText = value; }
  get disabled() { return this._disabled; }

  set disabled(value) {
    if (this._disabled === !!value) return;
    this._disabled = !!value;
    edited(this);
  }

  get cssRules() { return this._list; }
  get rules() { return this._list; }
  insertRule(rule, index = 0) { return insertRuleInto(this, this._rules, rule, index, true); }
  deleteRule(index) { deleteRuleFrom(this, this._rules, index, true); }

  // The legacy pair: a rule from a selector and declarations, appended unless an index is given; addRule returns -1.
  addRule(selector = "undefined", style = "undefined", index = undefined) {
    const declarations = String(style);
    this.insertRule(`${selector} { ${declarations}${declarations === "" ? "" : " "}}`, index === undefined ? this._rules.length : index);
    return -1;
  }

  removeRule(index = 0) { this.deleteRule(index); }

  /// A constructed sheet's rules from text; @import rules are not allowed in one and are dropped.
  replaceSync(text) {
    if (!this._constructed) {
      throw new DOMException("Failed to execute 'replaceSync' on 'CSSStyleSheet': Can't call replaceSync on non-constructed CSSStyleSheets.", "NotAllowedError");
    }
    const rules = parseRules(withoutComments(String(text))).filter((rule) => rule.type !== TYPES.IMPORT_RULE);
    for (const rule of this._rules) adopt([rule], null, null);
    this._rules.splice(0, this._rules.length, ...rules);
    adopt(rules, this, null);
    edited(this);
  }

  replace(text) {
    try {
      this.replaceSync(text);
      return Promise.resolve(this);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  get [Symbol.toStringTag]() { return "CSSStyleSheet"; }
}

/// The sheet of a <style> or a style sheet <link>: its rules from `text`, its media its element's `media` attribute,
/// `href` the <link>'s URL.
export function ownedSheet(owner, text, href) {
  const sheet = new CSSStyleSheet();
  sheet._constructed = false;
  sheet._owner = owner;
  sheet._href = href;
  sheet._source = text;
  const attribute = () => {
    const value = typeof owner.getAttribute === "function" ? owner.getAttribute("media") : null;
    return value === null || value === undefined ? (typeof owner.media === "string" ? owner.media : "") : String(value);
  };
  sheet._media = new MediaList(attribute, (value) => {
    if (typeof owner.setAttribute === "function") owner.setAttribute("media", value);
    edited(sheet);
  });
  const rules = parseRules(withoutComments(String(text)));
  sheet._rules.push(...rules);
  adopt(rules, sheet, null);
  return sheet;
}

/// `document.adoptedStyleSheets`: an array of constructed sheets that applies after the document's, changed in place
/// (`push`) or replaced.
export function adoptedSheets(changed) {
  const check = (sheet) => {
    if (!(sheet instanceof CSSStyleSheet) || !sheet._constructed) {
      throw new DOMException("Failed to set the 'adoptedStyleSheets' property on 'Document': Can't adopt non-constructed stylesheets.", "NotAllowedError");
    }
  };
  const make = (sheets) => new Proxy(sheets, {
    set(target, key, value) {
      if (typeof key === "string" && INDEX.test(key)) check(value);
      const ok = Reflect.set(target, key, value);
      changed();
      return ok;
    },
    deleteProperty(target, key) {
      const ok = Reflect.deleteProperty(target, key);
      changed();
      return ok;
    },
  });
  let list = make([]);
  return {
    get: () => list,
    set: (value) => {
      if (value === null || value === undefined || typeof value[Symbol.iterator] !== "function") {
        throw new TypeError("Failed to set the 'adoptedStyleSheets' property on 'Document': The provided value cannot be converted to a sequence.");
      }
      const sheets = [...value];
      sheets.forEach(check);
      list = make(sheets);
      changed();
    },
  };
}
