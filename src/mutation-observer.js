// MutationObserver (DOM Standard 4.3): an observer is told the changes to the nodes it observes -- children added or
// removed, attributes set or removed, a text or comment node's data changed (character-data.js) -- as records, delivered
// in a microtask after the change, observers in the order they were first given a record (the specification's pending
// mutation observers). Every Vite build's entry carries the
// modulepreload polyfill, which observes the document for <link> elements before anything else runs, and PixiJS's
// accessibility system watches the body for its canvas to arrive; with no MutationObserver, a Vite game
// (pixijs/open-games' Kuzushi) threw on its first line.
//
// The element tree is element.js's: a change is noted where it is made (appendChild, insertBefore, removeChild,
// setAttribute, removeAttribute), so innerHTML and a fragment's insertion are recorded as the child-by-child changes
// they are made of -- one record each rather than the specification's one record for the batch, which an observer
// reading addedNodes sees the same nodes from. The document is a plain object here, not its <html>'s parent node, so
// `observe(document, { subtree: true })` treats it as the root above documentElement. With no observer, a change costs
// one check.
import { reportException } from "./report.js";

const live = new Set();
let pending = [];
let scheduled = false;

// Whether `ancestor` is `node` or above it; a document object stands above its documentElement, which has no parent.
function isInclusiveAncestor(ancestor, node) {
  let top = null;
  for (let n = node; n; n = n.parentNode) {
    if (n === ancestor) return true;
    top = n;
  }
  return !!(ancestor && top && ancestor.documentElement === top);
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(deliver);
}

function deliver() {
  scheduled = false;
  const observers = pending;
  pending = [];
  for (const observer of observers) observer._notify();
}

export class MutationRecord {
  constructor(init) {
    this.type = init.type;
    this.target = init.target;
    this.addedNodes = init.addedNodes || [];
    this.removedNodes = init.removedNodes || [];
    this.previousSibling = init.previousSibling || null;
    this.nextSibling = init.nextSibling || null;
    this.attributeName = init.attributeName === undefined ? null : init.attributeName;
    this.attributeNamespace = null;
    this.oldValue = init.oldValue === undefined ? null : init.oldValue;
  }
}

export class MutationObserver {
  #callback;
  #records = [];
  #observed = new Map();

  constructor(callback) {
    if (typeof callback !== "function") {
      throw new TypeError("Failed to construct 'MutationObserver': parameter 1 is not of type 'MutationCallback'.");
    }
    this.#callback = callback;
  }

  observe(target, options = {}) {
    if (!target || typeof target !== "object") {
      throw new TypeError("Failed to execute 'observe' on 'MutationObserver': parameter 1 is not of type 'Node'.");
    }
    const o = Object(options);
    const attributeFilter = o.attributeFilter === undefined ? null : Array.from(o.attributeFilter, (name) => String(name).toLowerCase());
    const attributeOldValue = !!o.attributeOldValue;
    const characterDataOldValue = !!o.characterDataOldValue;
    const attributes = o.attributes === undefined ? attributeOldValue || attributeFilter !== null : !!o.attributes;
    const characterData = o.characterData === undefined ? characterDataOldValue : !!o.characterData;
    const childList = !!o.childList;
    if (!childList && !attributes && !characterData) {
      throw new TypeError("Failed to execute 'observe' on 'MutationObserver': The options object must set at least one of 'attributes', 'characterData', or 'childList' to true.");
    }
    if ((attributeOldValue || attributeFilter !== null) && !attributes) {
      throw new TypeError("Failed to execute 'observe' on 'MutationObserver': The options object may only set 'attributeOldValue' or 'attributeFilter' when 'attributes' is true or not present.");
    }
    if (characterDataOldValue && !characterData) {
      throw new TypeError("Failed to execute 'observe' on 'MutationObserver': The options object may only set 'characterDataOldValue' to true when 'characterData' is true or not present.");
    }
    this.#observed.set(target, { childList, attributes, characterData, subtree: !!o.subtree, attributeOldValue, attributeFilter, characterDataOldValue });
    live.add(this);
  }

  disconnect() {
    this.#observed.clear();
    this.#records = [];
    live.delete(this);
  }

  takeRecords() {
    const records = this.#records;
    this.#records = [];
    return records;
  }

  // The registration that sees a change of `type` at `node`, if any (the node itself, or an ancestor with `subtree`).
  _interest(node, type, attributeName) {
    let wanted = null;
    for (const [observed, options] of this.#observed) {
      if (observed !== node && !(options.subtree && isInclusiveAncestor(observed, node))) continue;
      if (type === "childList" && !options.childList) continue;
      if (type === "characterData" && !options.characterData) continue;
      if (type === "attributes") {
        if (!options.attributes) continue;
        if (options.attributeFilter && !options.attributeFilter.includes(attributeName)) continue;
      }
      // The old value goes to an observer when any registration that sees the change asks for it.
      if (wanted === null || (type === "attributes" && options.attributeOldValue)
        || (type === "characterData" && options.characterDataOldValue)) wanted = options;
    }
    return wanted;
  }

  _enqueue(record) {
    if (this.#records.length === 0) pending.push(this);
    this.#records.push(record);
    schedule();
  }

  _notify() {
    const records = this.takeRecords();
    if (!records.length) return;
    try {
      this.#callback.call(this, records, this);
    } catch (error) {
      reportException(error);
    }
  }
}

function notify(node, type, make, attributeName) {
  if (live.size === 0) return;
  for (const observer of live) {
    const options = observer._interest(node, type, attributeName);
    if (options) observer._enqueue(make(options));
  }
}

// `parent` gained `added` and lost `removed` between `previousSibling` and `nextSibling`.
export function noteChildList(parent, added, removed, previousSibling, nextSibling) {
  if (live.size === 0) return;
  notify(parent, "childList", () => new MutationRecord({
    type: "childList",
    target: parent,
    addedNodes: added,
    removedNodes: removed,
    previousSibling,
    nextSibling,
  }));
}

// `element`'s attribute `name` changed; it was `oldValue` (null when it had none).
export function noteAttribute(element, name, oldValue) {
  if (live.size === 0) return;
  notify(element, "attributes", (options) => new MutationRecord({
    type: "attributes",
    target: element,
    attributeName: name,
    oldValue: options.attributeOldValue ? oldValue : null,
  }), name);
}

// `node`'s data changed (character-data.js's "replace data"); it was `oldValue`.
export function noteCharacterData(node, oldValue) {
  if (live.size === 0) return;
  notify(node, "characterData", (options) => new MutationRecord({
    type: "characterData",
    target: node,
    oldValue: options.characterDataOldValue ? oldValue : null,
  }));
}
