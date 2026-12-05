// MutationObserver (src/mutation-observer.js), as the DOM Standard has it: records for children added and removed and
// attributes changed, delivered in a microtask in the order the observers were first given one, subtree observation from
// the document down, takeRecords and disconnect, and a callback's exception reported without stopping the others. Every
// Vite build's entry observes the document (its modulepreload polyfill) and threw here without one.
import assert from "node:assert/strict";

const reported = [];
globalThis.reportError = (error) => reported.push(error);
const { default: document } = await import("../src/document.js");
const { MutationObserver, MutationRecord } = await import("../src/mutation-observer.js");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// childList on the body: one record per insertion, delivered in a microtask, not synchronously.
{
  const seen = [];
  const observer = new MutationObserver((records, self) => { assert.equal(self, observer); seen.push(...records); });
  observer.observe(document.body, { childList: true });
  const first = document.createElement("div");
  const second = document.createElement("span");
  document.body.appendChild(first);
  document.body.appendChild(second);
  assert.equal(seen.length, 0, "records wait for the microtask");
  await Promise.resolve();
  assert.equal(seen.length, 2);
  assert.ok(seen[0] instanceof MutationRecord);
  assert.equal(seen[0].type, "childList");
  assert.equal(seen[0].target, document.body);
  assert.deepEqual(seen[0].addedNodes, [first]);
  assert.equal(seen[1].previousSibling, first);
  document.body.removeChild(first);
  await tick();
  assert.deepEqual(seen[2].removedNodes, [first]);
  assert.equal(seen[2].nextSibling, second);
  observer.disconnect();
  document.body.removeChild(second);
  await tick();
  assert.equal(seen.length, 3, "a disconnected observer hears nothing");
}

// The Vite modulepreload polyfill's shape: the document observed with subtree, a <link> added under head.
{
  const links = [];
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "childList") for (const node of record.addedNodes) if (node.tagName === "LINK") links.push(node);
    }
  }).observe(document, { childList: true, subtree: true });
  const link = document.createElement("link");
  link.rel = "modulepreload";
  document.head.appendChild(link);
  const deep = document.createElement("div");
  document.body.appendChild(deep);
  deep.appendChild(document.createElement("link"));
  await tick();
  assert.equal(links.length, 2, "a change anywhere under the document reaches an observer of the document with subtree");
}

// attributes: oldValue only when asked, attributeFilter, a removal recorded with its old value.
{
  const el = document.createElement("div");
  el.setAttribute("data-a", "1");
  const plain = [];
  const withOld = [];
  new MutationObserver((r) => plain.push(...r)).observe(el, { attributes: true });
  new MutationObserver((r) => withOld.push(...r)).observe(el, { attributeOldValue: true, attributeFilter: ["data-a"] });
  el.setAttribute("data-a", "2");
  el.setAttribute("title", "t");
  el.removeAttribute("data-a");
  await tick();
  assert.deepEqual(plain.map((r) => [r.attributeName, r.oldValue]), [["data-a", null], ["title", null], ["data-a", null]]);
  assert.deepEqual(withOld.map((r) => [r.attributeName, r.oldValue]), [["data-a", "1"], ["data-a", "2"]]);
}

// takeRecords empties the queue: what it took is not delivered again.
{
  const delivered = [];
  const observer = new MutationObserver((r) => delivered.push(...r));
  const host = document.createElement("div");
  observer.observe(host, { childList: true });
  host.appendChild(document.createElement("p"));
  assert.equal(observer.takeRecords().length, 1);
  await tick();
  assert.equal(delivered.length, 0);
}

// Observers are called in the order they were first given a record; one that throws is reported and the next still runs.
{
  reported.length = 0;
  const order = [];
  const host = document.createElement("div");
  const late = new MutationObserver(() => order.push("late"));
  const early = new MutationObserver(() => { order.push("early"); throw new RangeError("from a callback"); });
  early.observe(host, { childList: true });
  late.observe(host, { attributes: true });
  host.appendChild(document.createElement("p"));
  host.setAttribute("x", "1");
  await tick();
  assert.deepEqual(order, ["early", "late"]);
  assert.equal(reported.length, 1);
  assert.equal(reported[0].message, "from a callback");
}

// Moving a node before a sibling in the same parent puts it right where asked.
{
  const host = document.createElement("div");
  const [a, b, c] = ["a", "b", "c"].map((id) => { const e = document.createElement("i"); e.id = id; host.appendChild(e); return e; });
  host.insertBefore(a, c);
  assert.deepEqual(host.children.map((e) => e.id), ["b", "a", "c"]);
  void b;
}

// The options the specification refuses.
{
  const observer = new MutationObserver(() => {});
  assert.throws(() => observer.observe(document.body, {}), TypeError);
  assert.throws(() => observer.observe(document.body, { attributes: false, attributeOldValue: true }), TypeError);
  assert.throws(() => new MutationObserver(), TypeError);
}
console.log("mutation-observer: ok");
