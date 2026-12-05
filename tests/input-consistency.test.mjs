// Offline acceptance coverage for the input-state-consistency task:
//
//   A1  gamepad disconnect event carries the SAME pad object already marked
//       connected=false; the slot becomes null, the array length is unchanged
//       and later slots do not shift;
//   A2  reconnect at the same slot: the connect event's gamepad and
//       navigator.getGamepads()[index] are the same object, with button/axis
//       counts ready when the event fires;
//   A3  a runtime without gamepad capability gets one shared FROZEN empty
//       array from every getGamepads() call (no per-call allocation);
//   A4  touchcancel with an active pointer capture emits
//       pointercancel, pointerout, pointerleave, lostpointercapture in that
//       order and clears hasPointerCapture / the capture Set;
//   A5  cancelling the PRIMARY touch makes the next contact isPrimary again;
//   A6  preventDefault() on one contact's pointerdown suppresses only that
//       contact's compatibility mouse stream; a later contact works;
//   plus the combined hotplug + cancel + capture sequence and the rule that
//       no runtime private hook is published on window/navigator.
//
// Everything here runs offline: the gamepad transport is the local
// tests/helpers/gamepad-transport.mjs fixture (a faithful contract double of
// the engine's input/04_gamepad.js), and touch/mouse events are driven through
// the same `migo.*` callbacks the real runtime registers. No network access,
// no MIGO_ENGINE_TOKEN, no MIGO_RUNTIME_DIR needed.
//
// Run with `node tests/input-consistency.test.mjs` or via `npm test`.

import assert from "node:assert/strict";
import { getGamepads, connectGamepadEvents } from "../src/gamepad.js";
import { createPointerBridge, installPointerCapture } from "../src/pointer.js";
import EventTarget from "../src/event-target.js";
import { createGamepadTransport } from "./helpers/gamepad-transport.mjs";

let failures = 0;
const sections = [];
async function section(name, fn) {
  try {
    await fn();
    sections.push([name, true]);
    console.log("ok -", name);
  } catch (error) {
    failures++;
    sections.push([name, false]);
    console.error("FAIL -", name, "\n   ", error && error.stack ? error.stack.split("\n").slice(0, 4).join("\n    ") : error);
  }
}
const flush = (ms = 2) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, { timeout = 3000, interval = 10 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (predicate()) return;
    if (Date.now() > deadline) throw new Error("waitFor condition not reached within " + timeout + "ms");
    await flush(interval);
  }
}

// ===========================================================================
// Part 1 — pointer bridge unit checks (synchronous, no host/runtime wiring).
// These pin the event order and the capture/primary invariants directly.
// ===========================================================================

function bridgeHarness() {
  const canvas = new EventTarget();
  installPointerCapture(canvas);
  const emitted = [];
  const emit = (event) => {
    emitted.push(event);
    event.target = canvas;
    canvas.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const bridge = createPointerBridge(emit, canvas);
  return { canvas, bridge, emitted };
}

const touch0 = { identifier: 0, clientX: 12, clientY: 34, force: 0.6 };
const touch1 = { identifier: 1, clientX: 50, clientY: 60, force: 0 };
const PID0 = 2 + 0; // TOUCH_ID_BASE + identifier
const PID1 = 2 + 1;

await section("A4 unit: touchcancel releases canvas capture in spec order", () => {
  const { canvas, bridge } = bridgeHarness();
  bridge.touch("touchstart", [touch0], 1);
  canvas.setPointerCapture(PID0);
  assert.equal(canvas.hasPointerCapture(PID0), true);

  const order = [];
  for (const type of ["pointercancel", "pointerout", "pointerleave", "lostpointercapture"]) {
    canvas.addEventListener(type, (e) => order.push(type + ":" + e.pointerId));
  }
  bridge.touch("touchcancel", [touch0], 2);

  assert.deepEqual(order, [
    `pointercancel:${PID0}`,
    `pointerout:${PID0}`,
    `pointerleave:${PID0}`,
    `lostpointercapture:${PID0}`,
  ], "cancel sequence order, with lostpointercapture last");
  assert.equal(canvas.hasPointerCapture(PID0), false, "hasPointerCapture cleared");
  assert.ok(canvas._pointerCaptures == null || !canvas._pointerCaptures.has(PID0), "per-element capture Set has no residue");
});

await section("A4 unit: capture taken on ANOTHER element is released on cancel", () => {
  const { canvas, bridge } = bridgeHarness();
  const other = new EventTarget();
  installPointerCapture(other);
  bridge.touch("touchstart", [touch0], 1);
  // The engine captured this touch pointer on a DOM node it listens to, not on
  // the bridge's canvas.
  other.setPointerCapture(PID0);
  assert.equal(other.hasPointerCapture(PID0), true);
  let lostOnOther = null;
  other.addEventListener("lostpointercapture", (e) => { lostOnOther = e.pointerId; });

  bridge.touch("touchcancel", [touch0], 2);

  assert.equal(lostOnOther, PID0, "lostpointercapture fires on the actual capture holder");
  assert.equal(other.hasPointerCapture(PID0), false, "the other element's capture is released");
  assert.ok(other._pointerCaptures == null || other._pointerCaptures.size === 0, "its capture Set is empty");
  assert.equal(canvas.hasPointerCapture(PID0), false, "canvas bookkeeping stays consistent");
});

await section("A5 unit: cancelling the primary touch makes the next contact primary", () => {
  const { bridge, emitted } = bridgeHarness();
  bridge.touch("touchstart", [touch0], 1);
  assert.equal(emitted.filter((e) => e.type === "pointerdown").at(-1).isPrimary, true);

  bridge.touch("touchcancel", [touch0], 2); // primary gone, capture released

  bridge.touch("touchstart", [touch1], 3);
  const nextDown = emitted.filter((e) => e.type === "pointerdown").at(-1);
  assert.equal(nextDown.pointerId, PID1);
  assert.equal(nextDown.isPrimary, true, "the next fallen contact is primary again");

  // A new contact reusing the cancelled identifier is primary too.
  bridge.touch("touchend", [touch1], 4);
  bridge.touch("touchstart", [touch0], 5);
  const reused = emitted.filter((e) => e.type === "pointerdown").at(-1);
  assert.equal(reused.pointerId, PID0);
  assert.equal(reused.isPrimary, true, "the reused id becomes primary after its cancellation");
});

await section("A6 unit: a prevented pointerdown is reported per contact, not globally", () => {
  const { canvas, bridge, emitted } = bridgeHarness();
  // Only the first contact's pointerdown is cancelled.
  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerId === PID0) e.preventDefault();
  });
  const preventedFirst = bridge.touch("touchstart", [touch0], 1);
  assert.equal(preventedFirst, true, "the bridge reports this pointerdown was prevented");
  assert.equal(emitted.filter((e) => e.type === "pointerdown").at(-1).defaultPrevented, true);
  bridge.touch("touchend", [touch0], 2);

  const preventedSecond = bridge.touch("touchstart", [touch1], 3);
  assert.equal(preventedSecond, false, "a later contact's pointerdown is not suppressed");
  const secondDown = emitted.filter((e) => e.type === "pointerdown").at(-1);
  assert.equal(secondDown.pointerId, PID1);
  assert.equal(secondDown.defaultPrevented, false, "the later event itself was not cancelled");
});

await section("capture Set stays empty after a normal touchend with capture", () => {
  const { canvas, bridge } = bridgeHarness();
  bridge.touch("touchstart", [touch1], 1);
  canvas.setPointerCapture(PID1);
  const order = [];
  canvas.addEventListener("lostpointercapture", (e) => order.push(e.pointerId));
  bridge.touch("touchend", [touch1], 2);
  assert.deepEqual(order, [PID1]);
  assert.equal(canvas.hasPointerCapture(PID1), false);
  assert.ok(canvas._pointerCaptures == null || canvas._pointerCaptures.size === 0);
});

// ===========================================================================
// Part 2 — A3 at the gamepad module boundary with a mutable transport global.
// ===========================================================================

await section("A3: no gamepad capability -> one shared frozen empty array", () => {
  const prior = globalThis.migo;
  try {
    globalThis.migo = {}; // runtime present but exposes no gamepad API
    const a = getGamepads();
    const b = getGamepads();
    assert.equal(a, b, "the same array instance is returned on every call");
    assert.ok(Object.isFrozen(a), "the shared empty array is frozen");
    assert.equal(a.length, 0);

    globalThis.migo = { getGamepads: () => null }; // transport answers null
    assert.equal(getGamepads(), a, "a null transport answer falls back to the shared array");

    delete globalThis.migo; // no runtime at all
    assert.equal(getGamepads(), a, "no migo global still yields the shared array");
  } finally {
    if (prior === undefined) delete globalThis.migo;
    else globalThis.migo = prior;
  }
});

await section("A1 boundary: a naive transport's disconnect pad is marked false on the same object", () => {
  const prior = globalThis.migo;
  try {
    // A simple transport that delivers the old mutable record while its flag is
    // still true -- the contradictory state the task describes. The adapter must
    // mark that SAME object disconnected before the event crosses to content.
    const naivePad = { index: 0, id: "Naive Pad", connected: true, axes: [0, 0], buttons: [] };
    const cb = {};
    globalThis.migo = {
      getGamepads: () => [naivePad],
      onGamepadConnected: (fn) => { cb.connected = fn; },
      onGamepadDisconnected: (fn) => { cb.disconnected = fn; },
    };
    const events = [];
    assert.equal(connectGamepadEvents((e) => events.push(e)), true, "transport wired");
    cb.disconnected({ type: "gamepaddisconnected", gamepad: naivePad });
    assert.equal(events.length, 1);
    assert.equal(events[0].type, "gamepaddisconnected");
    assert.equal(events[0].gamepad, naivePad, "the event carries the SAME object");
    assert.equal(naivePad.connected, false, "the same object is marked connected=false");

    // The real runtime's shape: a frozen pad whose `connected` is a live getter
    // already reading false. The forwarder must not throw and must keep identity.
    let frozenDisconnect = null;
    const frozenPad = Object.freeze({
      index: 1,
      id: "Frozen Pad",
      get connected() { return false; },
    });
    globalThis.migo = {
      getGamepads: () => [null, frozenPad],
      onGamepadDisconnected: (fn) => { frozenDisconnect = fn; },
    };
    const frozenEvents = [];
    assert.equal(connectGamepadEvents((e) => frozenEvents.push(e)), true);
    assert.doesNotThrow(
      () => frozenDisconnect({ type: "gamepaddisconnected", gamepad: frozenPad }),
      "frozen/getter view dispatch stays safe",
    );
    assert.equal(frozenEvents[0].gamepad, frozenPad);
    assert.equal(frozenEvents[0].gamepad.connected, false);
  } finally {
    if (prior === undefined) delete globalThis.migo;
    else globalThis.migo = prior;
  }
});

// ===========================================================================
// Part 3 — full adapter boot over a local fake migo with the gamepad fixture
// and the touch/mouse callback surface. This is the same wiring engines use:
// src/index.js publishes navigator/window/canvas and routes host events.
// ===========================================================================

const gp = createGamepadTransport();
const deliver = {};

function makeHostCanvas() {
  const listeners = new Map();
  return {
    width: 390,
    height: 844,
    getContext: () => ({}),
    toDataURL: () => "data:,",
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) || [])]) fn.call(this, event);
      return true;
    },
  };
}

globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "zh-CN", version: "1.2.3", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: makeHostCanvas,
  onTouchStart: (cb) => { deliver.touchstart = cb; },
  onTouchMove: (cb) => { deliver.touchmove = cb; },
  onTouchEnd: (cb) => { deliver.touchend = cb; },
  onTouchCancel: (cb) => { deliver.touchcancel = cb; },
  onMouseDown: (cb) => { deliver.mousedown = cb; },
  onMouseMove: (cb) => { deliver.mousemove = cb; },
  onMouseUp: (cb) => { deliver.mouseup = cb; },
  // Public gamepad transport surface only. The _internalTrigger* pumps stay on
  // the local `gp` fixture and are never copied onto `migo` or globalThis.
  getGamepads: gp.getGamepads,
  onGamepadConnected: gp.onGamepadConnected,
  offGamepadConnected: gp.offGamepadConnected,
  onGamepadDisconnected: gp.onGamepadDisconnected,
  offGamepadDisconnected: gp.offGamepadDisconnected,
};

await import("../src/index.js");

const { navigator, document } = globalThis;
const canvas = globalThis.canvas;
assert.ok(canvas, "the adapter published the global canvas");
assert.equal(typeof navigator.getGamepads, "function");

const gpWindowEvents = [];
globalThis.addEventListener("gamepadconnected", (e) => gpWindowEvents.push(e));
globalThis.addEventListener("gamepaddisconnected", (e) => gpWindowEvents.push(e));

await section("A1+A2 integrated: connect identity/counts, disconnect consistency, reconnect same object", () => {
  // Sparse layout: pad B at slot 0, pad A at slot 2 (slots 1 is an explicit null).
  const padB = gp._internalTriggerGamepadConnected(0, "Pad B", "standard", 2, 4);
  const padA = gp._internalTriggerGamepadConnected(2, "Pad A", "standard", 4, 8);

  const connA = gpWindowEvents.find((e) => e.type === "gamepadconnected" && e.gamepad === padA);
  assert.ok(connA, "gamepadconnected dispatched for pad A");
  assert.ok(connA instanceof globalThis.GamepadEvent, "event is a GamepadEvent");
  assert.equal(connA.gamepad, navigator.getGamepads()[2], "connect event pad === query slot at dispatch");
  assert.equal(connA.gamepad.axes.length, 4, "axis count ready in the connect listener");
  assert.equal(connA.gamepad.buttons.length, 8, "button count ready in the connect listener");
  assert.equal(connA.gamepad.mapping, "standard");

  const layout = navigator.getGamepads();
  assert.equal(layout.length, 3, "array spans the highest index");
  assert.equal(layout[0], padB, "slot 0 holds pad B");
  assert.equal(layout[1], null, "skipped slot is explicit null");
  assert.equal(layout[2], padA, "slot 2 holds pad A");
  assert.equal(Object.isFrozen(padA), true, "the pad view is frozen");

  // Disconnect A at slot 2: observe state FROM INSIDE the event listener.
  let inside = null;
  const observe = (e) => {
    if (e.type === "gamepaddisconnected" && e.gamepad === padA) {
      inside = { connected: e.gamepad.connected, slot2: navigator.getGamepads()[2] };
    }
  };
  globalThis.addEventListener("gamepaddisconnected", observe);
  gp._internalTriggerGamepadDisconnected(2);
  globalThis.removeEventListener("gamepaddisconnected", observe);

  assert.ok(inside, "disconnect listener ran");
  assert.equal(inside.connected, false, "the event's pad is already marked connected=false");
  assert.equal(inside.slot2, null, "the slot is already null during the disconnect dispatch");

  const after = navigator.getGamepads();
  assert.equal(after[2], null, "slot emptied after disconnect");
  assert.equal(after.length, 3, "array length unchanged (no collapse)");
  assert.equal(after[0], padB, "the earlier slot's pad is untouched");
  const disc = gpWindowEvents.filter((e) => e.type === "gamepaddisconnected").at(-1);
  assert.equal(disc.gamepad, padA, "disconnect carries the same object content queries knew");
  assert.equal(padA.connected, false, "the carried object reports disconnected afterwards");

  // Reconnect the same pad at the same slot: the fixture keeps the stable view.
  const reconnected = gp._internalTriggerGamepadConnected(2, "Pad A", "standard", 4, 8);
  assert.equal(reconnected, padA, "same pad object reused across disconnect/reconnect");
  const connRe = gpWindowEvents.filter((e) => e.type === "gamepadconnected").at(-1);
  assert.equal(connRe.gamepad, padA, "reconnect event carries the same object");
  assert.equal(navigator.getGamepads()[2], padA, "reconnect event and query return the same object");
  assert.equal(connRe.gamepad.axes.length, 4, "axes ready at reconnect");
  assert.equal(connRe.gamepad.buttons.length, 8, "buttons ready at reconnect");

  // Disconnect the slot-0 pad too, and verify a higher slot never shifts.
  gp._internalTriggerGamepadDisconnected(0);
  const finalLayout = navigator.getGamepads();
  assert.equal(finalLayout.length, 3, "length still 3 after the second disconnect");
  assert.equal(finalLayout[0], null);
  assert.equal(finalLayout[2], padA, "the slot behind the disconnected index is unchanged");
  gp._internalTriggerGamepadDisconnected(2); // tidy: leave no pads connected
});

// Canvas-level ordered event log for the integrated pointer scenarios.
const canvasLog = [];
const logTypes = ["pointerover", "pointerenter", "pointerdown", "pointermove", "pointerup", "pointercancel",
  "pointerout", "pointerleave", "gotpointercapture", "lostpointercapture",
  "touchstart", "touchmove", "touchend", "touchcancel", "mousedown", "mousemove", "mouseup", "click"];
for (const type of logTypes) canvas.addEventListener(type, (e) => canvasLog.push(type));

await section("A4 integrated: touchcancel + capture through index.js yields the full ordered stream", () => {
  const t = { identifier: 10, clientX: 12, clientY: 34, force: 0.6 }; // pid 12
  const pid = 2 + 10;
  deliver.touchstart({ touches: [t], changedTouches: [t], timeStamp: 100 });
  assert.ok(canvasLog.includes("pointerdown"), "pointerdown reached the canvas");
  canvas.setPointerCapture(pid);
  assert.equal(canvas.hasPointerCapture(pid), true);
  canvasLog.length = 0;

  deliver.touchcancel({ touches: [], changedTouches: [t], timeStamp: 101 });

  assert.deepEqual(canvasLog, [
    "pointercancel",
    "pointerout",
    "pointerleave",
    "lostpointercapture",
    "touchcancel",
  ], "the exact cancellation order engines rely on");
  assert.equal(canvas.hasPointerCapture(pid), false);
  assert.ok(canvas._pointerCaptures == null || !canvas._pointerCaptures.has(pid), "capture Set residue-free");
});

await section("A5 integrated: primary touch cancelled -> next touch isPrimary", async () => {
  const primary = { identifier: 11, clientX: 10, clientY: 10 }; // pid 13, primary
  deliver.touchstart({ touches: [primary], changedTouches: [primary], timeStamp: 200 });

  // Capture and cancel the PRIMARY contact.
  canvas.setPointerCapture(2 + 11);
  deliver.touchcancel({ touches: [], changedTouches: [primary], timeStamp: 201 });
  assert.equal(canvas.hasPointerCapture(2 + 11), false);
  await flush();

  // The next fallen contact (new identifier) must be primary.
  const next = { identifier: 12, clientX: 40, clientY: 50 }; // pid 14
  let nextEvent = null;
  const grab = (e) => { if (e.pointerId === 14) nextEvent = e; };
  canvas.addEventListener("pointerdown", grab);
  deliver.touchstart({ touches: [next], changedTouches: [next], timeStamp: 202 });
  canvas.removeEventListener("pointerdown", grab);
  assert.ok(nextEvent, "the next pointerdown was dispatched");
  assert.equal(nextEvent.isPrimary, true, "isPrimary resets after the primary cancellation");

  deliver.touchend({ touches: [], changedTouches: [next], timeStamp: 203 });
  await flush();
});

await section("A6 integrated: prevented pointerdown drops only that contact's compat mouse stream", async () => {
  const mouseLog = [];
  for (const type of ["mousedown", "mousemove", "mouseup", "click"]) {
    document.addEventListener(type, () => mouseLog.push(type));
  }

  // Contact X: its touch pointerdown is prevented (pid = 2 + 20 = 22).
  const x = { identifier: 20, clientX: 70, clientY: 80 };
  const cancelX = (e) => { if (e.type === "pointerdown" && e.pointerId === 22) e.preventDefault(); };
  canvas.addEventListener("pointerdown", cancelX);
  deliver.touchstart({ touches: [x], changedTouches: [x], timeStamp: 300 });

  // The host also reports the compatibility mouse press for the same point.
  mouseLog.length = 0;
  deliver.mousedown({ x: 70, y: 80, button: 0, timeStamp: 300 });
  deliver.mousemove({ x: 71, y: 81, button: 0, movementX: 1, movementY: 1, timeStamp: 301 });
  deliver.mouseup({ x: 71, y: 81, button: 0, timeStamp: 302 });
  await flush(5);
  assert.deepEqual(mouseLog, [], "the cancelled contact gets NO compatibility mouse events (not even click)");

  deliver.touchend({ touches: [], changedTouches: [x], timeStamp: 303 });
  canvas.removeEventListener("pointerdown", cancelX);
  await flush(5);

  // Contact Y: a fresh, un-cancelled contact at another point pairs with its
  // mouse report and the full compatibility stream must still flow.
  const y = { identifier: 21, clientX: 90, clientY: 90 }; // pid 23
  deliver.touchstart({ touches: [y], changedTouches: [y], timeStamp: 310 });
  mouseLog.length = 0;
  deliver.mousedown({ x: 90, y: 90, button: 0, timeStamp: 310 });
  deliver.mouseup({ x: 90, y: 90, button: 0, timeStamp: 311 });
  await waitFor(() => mouseLog.includes("click"), { timeout: 2000 });
  assert.deepEqual(mouseLog, ["mousedown", "mouseup", "click"],
    "a later contact's compatibility mouse stream is unaffected by the earlier prevention");
  deliver.touchend({ touches: [], changedTouches: [y], timeStamp: 312 });
  await flush(5);
});

await section("combined: gamepad hotplug + primary touch cancel + capture reconcile in one sequence", async () => {
  // A pad is connected at slot 4 while a primary touch holds capture.
  const pad = gp._internalTriggerGamepadConnected(4, "Combo Pad", "standard", 4, 8);
  const t = { identifier: 30, clientX: 200, clientY: 200 }; // pid 32
  deliver.touchstart({ touches: [t], changedTouches: [t], timeStamp: 400 });
  canvas.setPointerCapture(32);
  assert.equal(canvas.hasPointerCapture(32), true);

  // Both disruptive notifications land back-to-back, in the same turn.
  const gpDisc = [];
  const gpGrab = (e) => { if (e.type === "gamepaddisconnected") gpDisc.push(e); };
  globalThis.addEventListener("gamepaddisconnected", gpGrab);
  gp._internalTriggerGamepadDisconnected(4);
  deliver.touchcancel({ touches: [], changedTouches: [t], timeStamp: 401 });
  globalThis.removeEventListener("gamepaddisconnected", gpGrab);

  // Gamepad view is consistent.
  assert.equal(gpDisc.length, 1);
  assert.equal(gpDisc[0].gamepad, pad);
  assert.equal(pad.connected, false);
  const pads = navigator.getGamepads();
  assert.equal(pads[4], null);
  assert.equal(pads.length, 5, "slot array keeps its length across the combined event");

  // Pointer/capture state is consistent.
  assert.equal(canvas.hasPointerCapture(32), false);
  assert.ok(canvas._pointerCaptures == null || !canvas._pointerCaptures.has(32));

  // The very next touch is primary and can take capture again cleanly.
  const t2 = { identifier: 31, clientX: 210, clientY: 210 }; // pid 33
  let down = null;
  const grabDown = (e) => { if (e.pointerId === 33) down = e; };
  canvas.addEventListener("pointerdown", grabDown);
  deliver.touchstart({ touches: [t2], changedTouches: [t2], timeStamp: 402 });
  canvas.removeEventListener("pointerdown", grabDown);
  assert.ok(down && down.isPrimary === true, "next touch after the combined cancel is primary");
  canvas.setPointerCapture(33);
  assert.equal(canvas.hasPointerCapture(33), true, "capture can be taken by the new contact");
  deliver.touchend({ touches: [], changedTouches: [t2], timeStamp: 403 });
  await flush(5);
  assert.equal(canvas.hasPointerCapture(33), false, "new contact's capture released on end");
});

await section("privacy: no runtime private hook reaches page-visible globals", () => {
  for (const hidden of [
    "_internalTriggerGamepadConnected",
    "_internalTriggerGamepadDisconnected",
    "_internalTriggerGamepadState",
    "onGamepadConnected",
    "offGamepadConnected",
    "onGamepadDisconnected",
    "offGamepadDisconnected",
  ]) {
    assert.equal(globalThis[hidden], undefined, `${hidden} is not on globalThis/window`);
    assert.equal(navigator[hidden], undefined, `${hidden} is not on navigator`);
  }
  // The fixture pumps live only on the test-local transport object.
  assert.equal(typeof gp._internalTriggerGamepadConnected, "function", "the test fixture still owns its pumps");
  // The adapter did not publish its internal capture registry or bridge.
  assert.equal(globalThis.createPointerBridge, undefined, "bridge factory is not a page global");
});

// ===========================================================================
// Summary
// ===========================================================================

const passed = sections.filter(([, ok]) => ok).length;
console.log(`\ninput-consistency: ${passed}/${sections.length} sections passed`);
if (failures > 0) {
  console.error(`input-consistency: ${failures} section(s) FAILED`);
  process.exit(1);
}
console.log("ALL INPUT-CONSISTENCY ASSERTIONS PASSED");
