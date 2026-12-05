// MessageChannel, MessagePort and MessageEvent (HTML): two entangled ports, each posting to the other. Pages use a
// channel as a scheduler -- React's and p5's run their next slice from a port's message, a task that comes sooner than
// a timer -- and to hand a worker or a processor its end of a conversation.
//
// A message is a structured clone of what was posted (the runtime's structuredClone: a function is a DataCloneError,
// thrown by postMessage), delivered to the other port as a task of its own, one per message, once that port is started
// -- by start(), or by setting its onmessage. Messages posted before then wait in its queue; a closed port sends and
// receives nothing.
import EventTarget from "./event-target.js";
import { Event } from "./events.js";
import { reportException } from "./report.js";

export class MessageEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.data = init.data === undefined ? null : init.data;
    this.origin = init.origin === undefined ? "" : String(init.origin);
    this.lastEventId = init.lastEventId === undefined ? "" : String(init.lastEventId);
    this.source = init.source === undefined ? null : init.source;
    this.ports = Object.freeze(Array.from(init.ports || []));
  }
}

const ENTANGLE = Symbol("MessagePort");

/// What `postMessage(message, transfer)` delivers (HTML's StructuredSerializeWithTransfer), for a port and a worker: a
/// structured clone of the message, through the runtime's structuredClone, with the objects in `transfer` -- a sequence,
/// or the `transfer` of a StructuredSerializeOptions -- moved into it. What cannot be cloned is the poster's
/// DataCloneError, thrown now, whether or not anyone will receive the message.
export function cloneMessage(message, transfer) {
  const list = Array.isArray(transfer) ? transfer : transfer && Array.isArray(transfer.transfer) ? transfer.transfer : [];
  try {
    return list.length ? structuredClone(message, { transfer: list }) : structuredClone(message);
  } catch (error) {
    // A runtime whose structuredClone transfers only ArrayBuffers (0.9.22 and before) refuses an ImageBitmap in the
    // list before it detaches anything -- and PixiJS's texture worker posts every bitmap it makes that way. The message
    // is then handed over as it is: one thread, so the bitmap is still the receiver's to use.
    if (error && error.name === "DataCloneError" && list.some((item) => !(item instanceof ArrayBuffer))) return message;
    throw error;
  }
}

export class MessagePort extends EventTarget {
  constructor(token) {
    if (token !== ENTANGLE) throw new TypeError("Illegal constructor");
    super();
    this._peer = null;
    this._queue = [];
    this._started = false;
    this._scheduled = false;
    this._closed = false;
    this._onmessage = null;
    this.onmessageerror = null;
  }

  get onmessage() {
    return this._onmessage;
  }

  // HTML: setting onmessage starts the port, as start() does.
  set onmessage(handler) {
    this._onmessage = typeof handler === "function" ? handler : null;
    if (this._onmessage) this.start();
  }

  postMessage(message, transfer = undefined) {
    const peer = this._peer;
    const data = cloneMessage(message, transfer);
    if (this._closed || peer === null || peer._closed) return;
    peer._queue.push(data);
    peer._schedule();
  }

  start() {
    if (this._started) return;
    this._started = true;
    this._schedule();
  }

  close() {
    this._closed = true;
    this._queue.length = 0;
  }

  _schedule() {
    if (!this._started || this._scheduled || this._closed || this._queue.length === 0) return;
    this._scheduled = true;
    setTimeout(() => {
      this._scheduled = false;
      this._deliver();
    }, 0);
  }

  // One message per task: the microtasks a handler queues run before the next message, as between two of a page's.
  _deliver() {
    if (this._closed || this._queue.length === 0) return;
    const data = this._queue.shift();
    const event = new MessageEvent("message", { data });
    event.target = this;
    event.currentTarget = this;
    if (this._onmessage) {
      try {
        this._onmessage.call(this, event);
      } catch (error) {
        reportException(error);
      }
    }
    this.dispatchEvent(event);
    this._schedule();
  }
}

export class MessageChannel {
  constructor() {
    this.port1 = new MessagePort(ENTANGLE);
    this.port2 = new MessagePort(ENTANGLE);
    this.port1._peer = this.port2;
    this.port2._peer = this.port1;
  }
}
