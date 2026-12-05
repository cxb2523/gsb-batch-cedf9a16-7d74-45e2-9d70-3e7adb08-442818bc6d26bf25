// Offline, dependency-free fixture of the runtime's Gamepad transport
// (`engine/crates/runtime-v8/src/input/04_gamepad.js` in the migo engine).
//
// tests/gamepad.test.mjs normally imports the REAL transport source (fetched
// from the private engine repo or read from MIGO_RUNTIME_DIR). When that source
// is unreachable -- the task's offline acceptance path -- that test falls back
// to this fixture, and tests/input-consistency.test.mjs uses it directly.
//
// It models the contract the real transport is documented (and asserted) to
// provide, which is exactly what src/gamepad.js is allowed to rely on:
//
//   * getGamepads() returns a FRESH array on every call; slots that have no pad
//     are explicit `null` elements (never holes, never undefined); the array
//     length is maxIndex + 1 and never shrinks when a pad disconnects, so
//     later slots do not shift;
//   * a connected pad is ONE stable frozen view object: the same reference is
//     returned by every getGamepads() call, carried by the connect/disconnect
//     events, and reused if the same pad reconnects at the same slot;
//   * button and axis arrays already have the declared counts when the
//     connect notification fires; the view is frozen in shape but its values
//     stay live through the internal state pumps;
//   * a disconnect marks the SAME object `connected = false` BEFORE the event
//     is dispatched and empties the slot;
//   * a rumble-capable pad exposes a stable vibrationActuator whose playEffect
//     records the motor tuple the native op receives.
//
// The `_internalTrigger*` pumps mirror the engine host's native entry points:
// they are test-only drivers and must never be published on `globalThis`,
// `navigator` or any page-facing object.

function makeButtonViews(entry) {
  // Stable frozen button views whose accessors read the entry's live state by
  // index, so a reconnect resetting the state stays visible through the same
  // frozen pad/button objects.
  return entry.live.buttons.map((_, i) =>
    Object.freeze({
      get pressed() {
        return entry.live.buttons[i].pressed;
      },
      get touched() {
        return entry.live.buttons[i].touched;
      },
      get value() {
        return entry.live.buttons[i].value;
      },
    }),
  );
}

function freshLive(axisCount, buttonCount) {
  return {
    connected: true,
    timestamp: performance.now(),
    axes: new Array(axisCount).fill(0),
    buttons: Array.from({ length: buttonCount }, () => ({ pressed: false, touched: false, value: 0 })),
  };
}

export function createGamepadTransport() {
  // Dense slot array: `slots[i]` is the stable pad view at index i or null.
  const slots = [];
  // index -> mutable per-pad entry (kept after disconnect so the same view can
  // report connected=false and be reused on reconnect).
  const entries = new Map();
  const connectedListeners = new Set();
  const disconnectedListeners = new Set();
  // Every rumble op call, as `[index, strongMagnitude, weakMagnitude, 0, 0, duration]`.
  const rumbles = [];

  function buildEntry(index, id, mapping, axisCount, buttonCount, rumble) {
    const entry = {
      index,
      id,
      mapping,
      rumble: !!rumble,
      live: freshLive(axisCount, buttonCount),
      buttonViews: [],
      actuator: null,
      pad: null,
    };
    entry.buttonViews = makeButtonViews(entry);
    if (entry.rumble) {
      entry.actuator = Object.freeze({
        effects: Object.freeze(["dual-rumble"]),
        playEffect(type, params = {}) {
          if (type !== "dual-rumble") {
            return Promise.reject(new DOMException(`The ${type} effect is not supported`, "NotSupportedError"));
          }
          rumbles.push([
            index,
            params.strongMagnitude ?? 0,
            params.weakMagnitude ?? 0,
            0,
            0,
            params.duration ?? 0,
          ]);
          return new Promise((resolve) => {
            setTimeout(() => resolve("complete"), Math.max(0, Number(params.duration) || 0));
          });
        },
      });
    }
    // The pad view is frozen in shape; its live fields are accessors over the
    // mutable entry state, mirroring the runtime's frozen views.
    entry.pad = Object.freeze({
      index,
      id,
      mapping,
      get connected() {
        return entry.live.connected;
      },
      get timestamp() {
        return entry.live.timestamp;
      },
      get axes() {
        // A fresh frozen snapshot per read: the array itself is frozen (so a
        // page write throws) while its values track the latest state sample.
        return Object.freeze(entry.live.axes.slice());
      },
      get buttons() {
        return Object.freeze(entry.buttonViews.slice());
      },
      get vibrationActuator() {
        return entry.actuator;
      },
    });
    return entry;
  }

  function getGamepads() {
    // Fresh array, as the Web contract and the adapter's pass-through expect.
    return slots.slice();
  }

  function onGamepadConnected(cb) {
    connectedListeners.add(cb);
  }
  function offGamepadConnected(cb) {
    connectedListeners.delete(cb);
  }
  function onGamepadDisconnected(cb) {
    disconnectedListeners.add(cb);
  }
  function offGamepadDisconnected(cb) {
    disconnectedListeners.delete(cb);
  }

  // Host pump: a pad appears at `index`. Counts are fixed up front and the
  // notification fires only after the slot and view are fully ready. When the
  // same index reconnects a pad that previously left, the SAME view object is
  // reused (its live state reset), matching the task's reconnect identity rule.
  function _internalTriggerGamepadConnected(index, id = "Test Pad", mapping = "standard", axisCount = 0, buttonCount = 0, rumble = 0) {
    while (slots.length <= index) slots.push(null);
    let entry = entries.get(index);
    if (entry) {
      // Reconnect of the same slot's pad: reuse the frozen view identity and
      // reset the live samples. Counts are rebuilt if the new report differs.
      entry.id = id;
      entry.mapping = mapping;
      entry.live = freshLive(axisCount, buttonCount);
      entry.buttonViews = makeButtonViews(entry);
    } else {
      entry = buildEntry(index, id, mapping, axisCount, buttonCount, rumble);
      entries.set(index, entry);
    }
    slots[index] = entry.pad;
    const payload = { type: "gamepadconnected", gamepad: entry.pad };
    for (const cb of [...connectedListeners]) cb(payload);
    return entry.pad;
  }

  // Host pump: a pad leaves `index`. The view is marked disconnected BEFORE
  // the notification, the slot is nulled (length untouched), and the event
  // carries the exact same object content queries still reference.
  function _internalTriggerGamepadDisconnected(index) {
    const entry = entries.get(index);
    if (!entry) return;
    entry.live.connected = false;
    slots[index] = null;
    const payload = { type: "gamepaddisconnected", gamepad: entry.pad };
    for (const cb of [...disconnectedListeners]) cb(payload);
  }

  // Host pump: a state sample. The sample layout mirrors the engine transport:
  // [axisCount, buttonCount, axisValues..., button triples (pressed, touched, value)...].
  function _internalTriggerGamepadState(index, _stamp, data) {
    const entry = entries.get(index);
    if (!entry || !Array.isArray(data)) return;
    const axisCount = data[0] | 0;
    const buttonCount = data[1] | 0;
    for (let a = 0; a < axisCount && a < entry.live.axes.length; a++) {
      entry.live.axes[a] = data[2 + a];
    }
    const offset = 2 + axisCount;
    for (let b = 0; b < buttonCount && b < entry.live.buttons.length; b++) {
      const pressedFlag = data[offset + b * 3];
      const touchedFlag = data[offset + b * 3 + 1];
      const value = data[offset + b * 3 + 2];
      const button = entry.live.buttons[b];
      button.pressed = !!pressedFlag;
      button.touched = !!touchedFlag;
      button.value = value === undefined ? (button.pressed ? 1 : 0) : value;
    }
    entry.live.timestamp = performance.now();
  }

  return {
    getGamepads,
    onGamepadConnected,
    offGamepadConnected,
    onGamepadDisconnected,
    offGamepadDisconnected,
    _internalTriggerGamepadConnected,
    _internalTriggerGamepadDisconnected,
    _internalTriggerGamepadState,
    rumbles,
  };
}
