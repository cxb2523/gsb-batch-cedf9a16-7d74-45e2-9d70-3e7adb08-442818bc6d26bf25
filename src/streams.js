// WHATWG Streams: the part a page uses to read a body as it arrives, to make a body of its own, and to pipe one through
// a transform.
//
// Engines that download big files read `response.body` chunk by chunk to show progress, and hand on what they read as a
// new Response over a ReadableStream of their own: Godot's web loader does both for its .wasm and .pck, and stops with
// "Fetch - Check web browser version" where `Response.prototype` has no `body`. Others inflate what they load by piping
// it through a DecompressionStream (PlayCanvas's zip entries, melonJS's Aseprite cels): `body.pipeThrough(ds)`. The
// runtime has no WHATWG stream, so these are: a ReadableStream with a default reader (read, releaseLock, cancel,
// closed), an underlying source's start / pull / cancel with a controller's enqueue / close / error, async iteration,
// tee (what Response.clone() of a streamed body is), pipeTo and pipeThrough; a WritableStream with its default writer
// and an underlying sink's start / write / close / abort; and a TransformStream. Byte streams and BYOB readers are not
// modelled; a readable has one chunk of queue (the high-water mark is 1).

import { AbortController } from "./abort.js";

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const handled = (promise) => { promise.catch(() => {}); return promise; };

export class ReadableStream {
  constructor(source = {}, _strategy = undefined) {
    this._source = source || {};
    this._queue = [];
    this._state = "readable";
    this._error = undefined;
    this._closeRequested = false;
    this._started = false;
    this._pulling = false;
    this._pullAgain = false;
    this._reader = null;
    this._requests = [];
    this._disturbed = false;
    const stream = this;
    this._controller = {
      enqueue(chunk) { stream._enqueue(chunk); },
      close() { stream._requestClose(); },
      error(reason) { stream._fail(reason); },
      get desiredSize() {
        if (stream._state === "errored") return null;
        if (stream._state === "closed") return 0;
        return 1 - stream._queue.length;
      },
    };
    let started;
    try {
      started = typeof this._source.start === "function" ? this._source.start(this._controller) : undefined;
    } catch (e) {
      this._fail(e);
      return;
    }
    Promise.resolve(started).then(
      () => { this._started = true; this._pullIfNeeded(); },
      (e) => this._fail(e),
    );
  }

  get locked() { return this._reader !== null; }

  getReader(options) {
    if (options && options.mode === "byob") throw new TypeError("ReadableStream: BYOB readers are not supported");
    if (this._reader) throw new TypeError("ReadableStream is locked to a reader");
    this._reader = new ReadableStreamDefaultReader(this);
    return this._reader;
  }

  cancel(reason) {
    if (this._reader) return Promise.reject(new TypeError("ReadableStream is locked to a reader"));
    return this._cancel(reason);
  }

  async *[Symbol.asyncIterator]() {
    const reader = this.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      reader.releaseLock();
    }
  }

  values() { return this[Symbol.asyncIterator](); }

  /// Every chunk of this stream written to `destination`, in order, one write at a time; the end closes it, an error on
  /// either side aborts or cancels the other (unless `preventClose` / `preventAbort` / `preventCancel`), and `signal`
  /// stops the pipe. Both stay locked until it has settled.
  pipeTo(destination, options = {}) {
    if (!(destination instanceof WritableStream)) {
      return Promise.reject(new TypeError("Failed to execute 'pipeTo' on 'ReadableStream': parameter 1 is not of type 'WritableStream'."));
    }
    if (this.locked) return Promise.reject(new TypeError("Failed to execute 'pipeTo' on 'ReadableStream': Cannot pipe a locked stream"));
    if (destination.locked) return Promise.reject(new TypeError("Failed to execute 'pipeTo' on 'ReadableStream': Cannot pipe to a locked stream"));
    const preventClose = Boolean(options && options.preventClose);
    const preventAbort = Boolean(options && options.preventAbort);
    const preventCancel = Boolean(options && options.preventCancel);
    const signal = options ? options.signal : undefined;
    const reader = this.getReader();
    const writer = destination.getWriter();
    const source = this;
    return new Promise((resolve, reject) => {
      let shuttingDown = false;
      let lastWrite = Promise.resolve();
      let onAbort = null;
      const finalize = (isError, error) => {
        if (signal && onAbort) signal.removeEventListener("abort", onAbort);
        writer.releaseLock();
        reader.releaseLock();
        if (isError) reject(error);
        else resolve();
      };
      // The pipe's "shutdown with an action": the writes already made finish first, then the action, then the locks go.
      const shutdown = (action, isError, error) => {
        if (shuttingDown) return;
        shuttingDown = true;
        lastWrite.catch(() => {}).then(() => (action ? action() : undefined)).then(
          () => finalize(isError, error),
          (actionError) => finalize(true, actionError),
        );
      };
      if (signal) {
        onAbort = () => {
          const reason = signal.reason;
          const actions = [];
          if (!preventAbort && destination._state === "writable") actions.push(() => destination._abort(reason));
          if (!preventCancel && source._state === "readable") actions.push(() => source._cancel(reason));
          shutdown(() => Promise.all(actions.map((act) => act())), true, reason);
        };
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener("abort", onAbort);
      }
      reader.closed.then(
        () => {},
        (error) => shutdown(preventAbort ? null : () => destination._abort(error), true, error),
      );
      writer.closed.then(
        () => {},
        (error) => shutdown(preventCancel ? null : () => source._cancel(error), true, error),
      );
      const pump = async () => {
        while (!shuttingDown) {
          try {
            await writer.ready;
          } catch (_) {
            return;                                     // the destination errored: writer.closed shuts down
          }
          if (shuttingDown) return;
          if (destination._state !== "writable" || destination._closeRequest) {
            const error = new TypeError("the destination was closed");
            shutdown(preventCancel ? null : () => source._cancel(error), true, error);
            return;
          }
          let step;
          try {
            step = await reader.read();
          } catch (_) {
            return;                                     // the source errored: reader.closed shuts down
          }
          if (shuttingDown) return;
          if (step.done) {
            shutdown(preventClose ? null : () => writer.close(), false);
            return;
          }
          lastWrite = handled(writer.write(step.value));
        }
      };
      pump();
    });
  }

  /// `transform.writable` fed from this stream; `transform.readable` returned.
  pipeThrough(transform, options = {}) {
    if (!transform || !(transform.writable instanceof WritableStream) || !(transform.readable instanceof ReadableStream)) {
      throw new TypeError("Failed to execute 'pipeThrough' on 'ReadableStream': parameter 1 must have a WritableStream writable and a ReadableStream readable.");
    }
    if (this.locked) throw new TypeError("Failed to execute 'pipeThrough' on 'ReadableStream': Cannot pipe a locked stream");
    if (transform.writable.locked) throw new TypeError("Failed to execute 'pipeThrough' on 'ReadableStream': Cannot pipe to a locked stream");
    handled(this.pipeTo(transform.writable, options));
    return transform.readable;
  }

  /// Two streams that each give every chunk of this one, which is locked to them from here on. A chunk is the same
  /// object in both, as the specification's default tee has it.
  tee() {
    const reader = this.getReader();
    const controllers = [null, null];
    const cancelled = [false, false];
    let reading = null;
    const pullFromSource = () => {
      if (reading) return reading;
      reading = reader.read().then(({ value, done }) => {
        reading = null;
        for (let k = 0; k < 2; k++) {
          if (cancelled[k]) continue;
          if (done) controllers[k].close();
          else controllers[k].enqueue(value);
        }
      }, (e) => {
        reading = null;
        for (let k = 0; k < 2; k++) if (!cancelled[k]) controllers[k].error(e);
      });
      return reading;
    };
    const branch = (k) => new ReadableStream({
      start(controller) { controllers[k] = controller; },
      pull() { return pullFromSource(); },
      cancel(reason) {
        cancelled[k] = true;
        if (cancelled[0] && cancelled[1]) return reader.cancel(reason);
        return undefined;
      },
    });
    return [branch(0), branch(1)];
  }

  _cancel(reason) {
    this._disturbed = true;
    if (this._state === "closed") return Promise.resolve();
    if (this._state === "errored") return Promise.reject(this._error);
    this._queue = [];
    this._close();
    const cancelled = typeof this._source.cancel === "function" ? this._source.cancel(reason) : undefined;
    return Promise.resolve(cancelled).then(() => undefined);
  }

  _enqueue(chunk) {
    if (this._state !== "readable" || this._closeRequested) throw new TypeError("ReadableStream: enqueue after close");
    const request = this._requests.shift();
    if (request) request.resolve({ value: chunk, done: false });
    else this._queue.push(chunk);
    this._pullIfNeeded();
  }

  _requestClose() {
    if (this._state !== "readable" || this._closeRequested) throw new TypeError("ReadableStream: close after close");
    this._closeRequested = true;
    if (this._queue.length === 0) this._close();
  }

  _close() {
    this._state = "closed";
    for (const request of this._requests.splice(0)) request.resolve({ value: undefined, done: true });
    if (this._reader) this._reader._settleClosed(true);
  }

  _fail(reason) {
    if (this._state !== "readable") return;
    this._state = "errored";
    this._error = reason;
    this._queue = [];
    for (const request of this._requests.splice(0)) request.reject(reason);
    if (this._reader) this._reader._settleClosed(false, reason);
  }

  _read() {
    this._disturbed = true;
    if (this._queue.length > 0) {
      const value = this._queue.shift();
      if (this._closeRequested && this._queue.length === 0) this._close();
      else this._pullIfNeeded();
      return Promise.resolve({ value, done: false });
    }
    if (this._state === "closed") return Promise.resolve({ value: undefined, done: true });
    if (this._state === "errored") return Promise.reject(this._error);
    const read = new Promise((resolve, reject) => this._requests.push({ resolve, reject }));
    this._pullIfNeeded();
    return read;
  }

  _pullIfNeeded() {
    if (!this._started || this._state !== "readable" || this._closeRequested) return;
    if (typeof this._source.pull !== "function") return;
    if (this._queue.length >= 1 && this._requests.length === 0) return;
    if (this._pulling) { this._pullAgain = true; return; }
    this._pulling = true;
    let pulled;
    try {
      pulled = this._source.pull(this._controller);
    } catch (e) {
      this._fail(e);
      return;
    }
    Promise.resolve(pulled).then(() => {
      this._pulling = false;
      if (this._pullAgain) { this._pullAgain = false; this._pullIfNeeded(); }
    }, (e) => this._fail(e));
  }
}

export class ReadableStreamDefaultReader {
  constructor(stream) {
    if (!(stream instanceof ReadableStream)) throw new TypeError("ReadableStreamDefaultReader needs a ReadableStream");
    if (stream._reader && stream._reader !== this) throw new TypeError("ReadableStream is locked to a reader");
    this._stream = stream;
    stream._reader = this;
    this.closed = new Promise((resolve, reject) => { this._closedResolve = resolve; this._closedReject = reject; });
    this.closed.catch(() => {});
    if (stream._state === "closed") this._settleClosed(true);
    if (stream._state === "errored") this._settleClosed(false, stream._error);
  }

  read() {
    if (!this._stream) return Promise.reject(new TypeError("ReadableStreamDefaultReader: the reader was released"));
    return this._stream._read();
  }

  releaseLock() {
    if (!this._stream) return;
    for (const request of this._stream._requests.splice(0)) request.reject(new TypeError("the reader was released"));
    this._stream._reader = null;
    this._stream = null;
  }

  cancel(reason) {
    if (!this._stream) return Promise.reject(new TypeError("ReadableStreamDefaultReader: the reader was released"));
    return this._stream._cancel(reason);
  }

  _settleClosed(ok, reason) {
    if (ok) this._closedResolve();
    else this._closedReject(reason);
  }
}

/// WritableStream: chunks handed to an underlying sink's write one at a time, in order, then its close; abort drops what
/// is queued. Its queue's size is counted by the strategy's `size` (1 a chunk by default) against its high-water mark
/// (1 by default), which is what the writer's `desiredSize` and `ready` say.
export class WritableStream {
  constructor(sink = {}, strategy = {}) {
    this._sink = sink || {};
    const mark = strategy && strategy.highWaterMark !== undefined ? Number(strategy.highWaterMark) : 1;
    if (Number.isNaN(mark) || mark < 0) throw new RangeError("Failed to construct 'WritableStream': The highWaterMark is invalid.");
    this._highWaterMark = mark;
    this._sizeOf = strategy && typeof strategy.size === "function" ? strategy.size : () => 1;
    this._state = "writable";                         // writable | erroring | errored | closed
    this._error = undefined;
    this._queue = [];                                 // { chunk, size, done } in order
    this._queueSize = 0;
    this._inFlight = null;                            // the write or close the sink is doing
    this._closeRequest = null;
    this._pendingAbort = null;                        // { reason, done } while a write in flight finishes
    this._started = false;
    this._writer = null;
    this._backpressure = false;
    const abort = new AbortController();
    const stream = this;
    this._abortController = abort;
    this._controller = {
      error(reason) { if (stream._state === "writable") stream._startErroring(reason); },
      get signal() { return abort.signal; },
    };
    let started;
    try {
      started = typeof this._sink.start === "function" ? this._sink.start(this._controller) : undefined;
    } catch (error) {
      this._startErroring(error);
      this._finishErroring();
      return;
    }
    this._updateBackpressure();
    Promise.resolve(started).then(
      () => { this._started = true; this._advance(); },
      (error) => {
        this._started = true;
        if (this._state === "writable") this._startErroring(error);
        if (this._state === "erroring") this._finishErroring();
      },
    );
  }

  get locked() { return this._writer !== null; }

  getWriter() {
    if (this._writer) throw new TypeError("Failed to execute 'getWriter' on 'WritableStream': Cannot create writer when WritableStream is locked");
    this._writer = new WritableStreamDefaultWriter(this);
    return this._writer;
  }

  abort(reason) {
    if (this._writer) return Promise.reject(new TypeError("Failed to execute 'abort' on 'WritableStream': Cannot abort a locked stream"));
    return this._abort(reason);
  }

  close() {
    if (this._writer) return Promise.reject(new TypeError("Failed to execute 'close' on 'WritableStream': Cannot close a locked stream"));
    return this._close();
  }

  _write(chunk) {
    if (this._state === "errored" || this._state === "erroring") return Promise.reject(this._error);
    if (this._state === "closed" || this._closeRequest) return Promise.reject(new TypeError("Cannot write to a closing or closed WritableStream"));
    let size;
    try {
      size = Number(this._sizeOf(chunk));
      if (!Number.isFinite(size) || size < 0) throw new RangeError("The chunk's size is not a finite, non-negative number.");
    } catch (error) {
      this._startErroring(error);
      return Promise.reject(error);
    }
    const done = deferred();
    this._queue.push({ chunk, size, done });
    this._queueSize += size;
    this._updateBackpressure();
    this._advance();
    return done.promise;
  }

  _close() {
    if (this._state === "closed" || this._closeRequest) return Promise.reject(new TypeError("Cannot close a closing or closed WritableStream"));
    if (this._state === "errored" || this._state === "erroring") return Promise.reject(this._error);
    this._closeRequest = deferred();
    // A writer waiting for room need not wait any more: nothing more may be written.
    if (this._backpressure && this._writer) this._writer._setReady(true);
    this._advance();
    return this._closeRequest.promise;
  }

  _abort(reason) {
    if (this._state === "closed" || this._state === "errored") return Promise.resolve();
    this._abortController.abort(reason);
    if (this._pendingAbort) return this._pendingAbort.done.promise;
    this._pendingAbort = { reason, done: deferred() };
    if (this._state === "writable") this._startErroring(reason);
    if (!this._inFlight && this._started) this._finishErroring();
    return this._pendingAbort.done.promise;
  }

  _startErroring(reason) {
    this._state = "erroring";
    this._error = reason;
    if (this._writer) this._writer._setReady(false, reason);
    if (!this._inFlight && this._started) this._finishErroring();
  }

  // Erroring becomes errored once nothing is in flight: what is queued is rejected, and an abort asks the sink to stop.
  _finishErroring() {
    if (this._state !== "erroring") return;
    this._state = "errored";
    for (const { done } of this._queue.splice(0)) done.reject(this._error);
    this._queueSize = 0;
    const pending = this._pendingAbort;
    const settle = (failed, error) => {
      if (this._closeRequest) { handled(this._closeRequest.promise); this._closeRequest.reject(this._error); }
      if (this._writer) this._writer._settleClosed(false, this._error);
      if (pending) failed ? pending.done.reject(error) : pending.done.resolve();
    };
    if (!pending) { settle(false); return; }
    let aborted;
    try {
      aborted = typeof this._sink.abort === "function" ? this._sink.abort(pending.reason) : undefined;
    } catch (error) {
      settle(true, error);
      return;
    }
    Promise.resolve(aborted).then(() => settle(false), (error) => settle(true, error));
  }

  _updateBackpressure() {
    const backpressure = this._highWaterMark - this._queueSize <= 0;
    if (backpressure === this._backpressure) return;
    this._backpressure = backpressure;
    if (this._writer && this._state === "writable" && !this._closeRequest) this._writer._setReady(!backpressure);
  }

  _advance() {
    if (!this._started || this._inFlight) return;
    if (this._state === "erroring") { this._finishErroring(); return; }
    if (this._state !== "writable") return;
    if (this._queue.length > 0) {
      const write = this._queue[0];
      this._inFlight = write;
      let written;
      try {
        written = typeof this._sink.write === "function" ? this._sink.write(write.chunk, this._controller) : undefined;
      } catch (error) {
        written = Promise.reject(error);
      }
      Promise.resolve(written).then(() => {
        this._inFlight = null;
        this._queue.shift();
        this._queueSize -= write.size;
        write.done.resolve();
        if (this._state === "writable") this._updateBackpressure();
        this._advance();
      }, (error) => {
        this._inFlight = null;
        this._queue.shift();
        this._queueSize -= write.size;
        write.done.reject(error);
        if (this._state === "writable") this._startErroring(error);
        this._finishErroring();
      });
      return;
    }
    if (this._closeRequest) {
      const close = this._closeRequest;
      this._inFlight = close;
      let closed;
      try {
        closed = typeof this._sink.close === "function" ? this._sink.close() : undefined;
      } catch (error) {
        closed = Promise.reject(error);
      }
      Promise.resolve(closed).then(() => {
        this._inFlight = null;
        if (this._pendingAbort) { this._pendingAbort.done.resolve(); this._pendingAbort = null; }
        this._state = "closed";
        this._closeRequest = null;
        close.resolve();
        if (this._writer) this._writer._settleClosed(true);
      }, (error) => {
        this._inFlight = null;
        this._closeRequest = null;
        close.reject(error);
        if (this._state === "writable") this._startErroring(error);
        this._finishErroring();
      });
    }
  }
}
Object.defineProperty(WritableStream.prototype, Symbol.toStringTag, { value: "WritableStream", configurable: true });

export class WritableStreamDefaultWriter {
  constructor(stream) {
    if (!(stream instanceof WritableStream)) throw new TypeError("Failed to construct 'WritableStreamDefaultWriter': parameter 1 is not of type 'WritableStream'.");
    if (stream._writer && stream._writer !== this) throw new TypeError("Failed to construct 'WritableStreamDefaultWriter': Cannot create writer when WritableStream is locked");
    this._stream = stream;
    stream._writer = this;
    this._closed = deferred();
    handled(this._closed.promise);
    this._closedSettled = false;
    this._ready = deferred();
    handled(this._ready.promise);
    this._readyState = "pending";                     // pending | resolved | rejected
    if (stream._state === "closed") { this._settleClosed(true); this._setReady(true); }
    else if (stream._state === "errored") { this._settleClosed(false, stream._error); this._setReady(false, stream._error); }
    else if (stream._state === "erroring") this._setReady(false, stream._error);
    else if (!stream._backpressure || stream._closeRequest) this._setReady(true);
  }

  get closed() { return this._closed.promise; }
  get ready() { return this._ready.promise; }

  get desiredSize() {
    if (!this._stream) throw new TypeError("The writer was released.");
    const stream = this._stream;
    if (stream._state === "errored" || stream._state === "erroring") return null;
    if (stream._state === "closed") return 0;
    return stream._highWaterMark - stream._queueSize;
  }

  write(chunk) {
    if (!this._stream) return Promise.reject(new TypeError("Failed to execute 'write' on 'WritableStreamDefaultWriter': The writer was released."));
    return this._stream._write(chunk);
  }

  close() {
    if (!this._stream) return Promise.reject(new TypeError("Failed to execute 'close' on 'WritableStreamDefaultWriter': The writer was released."));
    return this._stream._close();
  }

  abort(reason) {
    if (!this._stream) return Promise.reject(new TypeError("Failed to execute 'abort' on 'WritableStreamDefaultWriter': The writer was released."));
    return this._stream._abort(reason);
  }

  releaseLock() {
    const stream = this._stream;
    if (!stream) return;
    const released = new TypeError("The writer was released.");
    this._setReady(false, released);
    this._settleClosed(false, released);
    stream._writer = null;
    this._stream = null;
  }

  // `ready`: resolved while there is room (or the stream is closing), a new pending promise when there is not, rejected
  // once the stream errors.
  _setReady(ok, error) {
    const next = ok ? "resolved" : error !== undefined ? "rejected" : "pending";
    if (next === this._readyState && next !== "rejected") return;
    if (this._readyState !== "pending") { this._ready = deferred(); handled(this._ready.promise); }
    this._readyState = next;
    if (next === "resolved") this._ready.resolve();
    else if (next === "rejected") this._ready.reject(error);
  }

  // `closed`: settled once; a released writer's is a new rejected promise if it had already settled.
  _settleClosed(ok, error) {
    if (this._closedSettled) { this._closed = deferred(); handled(this._closed.promise); }
    this._closedSettled = true;
    if (ok) this._closed.resolve();
    else this._closed.reject(error);
  }
}

/// TransformStream: a writable side whose chunks go through the transformer's `transform` (by default as they are) onto
/// the readable side, `flush` when the writable side closes. A write waits while the readable side has a chunk no one has
/// read; an error on either side errors both.
export class TransformStream {
  constructor(transformer = {}, writableStrategy = {}, readableStrategy = undefined) {
    const t = transformer || {};
    if (t.readableType !== undefined) throw new RangeError("Failed to construct 'TransformStream': readableType is not supported.");
    if (t.writableType !== undefined) throw new RangeError("Failed to construct 'TransformStream': writableType is not supported.");
    const started = deferred();
    let readable = null;
    let readableController = null;
    let room = deferred();                            // resolved while the readable side wants a chunk
    const readableOpen = () => readable._state === "readable" && !readable._closeRequested;
    const errorBoth = (reason) => {
      if (readableOpen()) readableController.error(reason);
      if (writable._state === "writable") writable._startErroring(reason);
      room.resolve();
    };
    const controller = {
      enqueue(chunk) {
        if (!readableOpen()) throw new TypeError("Failed to execute 'enqueue' on 'TransformStreamDefaultController': Readable side is not in a state that permits enqueue");
        readableController.enqueue(chunk);
        if (readableController.desiredSize <= 0 && readable._requests.length === 0) room = deferred();
      },
      error(reason) { errorBoth(reason); },
      terminate() {
        if (readableOpen()) readableController.close();
        if (writable._state === "writable") writable._startErroring(new TypeError("The transform stream has been terminated"));
        room.resolve();
      },
      get desiredSize() { return readableController.desiredSize; },
    };
    readable = new ReadableStream({
      start(c) { readableController = c; return started.promise; },
      pull() { room.resolve(); },
      cancel(reason) {
        if (writable._state === "writable") writable._startErroring(reason);
        room.resolve();
        return typeof t.cancel === "function" ? t.cancel(reason) : undefined;
      },
    }, readableStrategy);
    const transform = typeof t.transform === "function"
      ? (chunk) => t.transform(chunk, controller)
      : (chunk) => controller.enqueue(chunk);
    const writable = new WritableStream({
      start() { return started.promise; },
      async write(chunk) {
        await room.promise;
        if (writable._state !== "writable") throw writable._error;
        try {
          await transform(chunk);
        } catch (error) {
          errorBoth(error);
          throw error;
        }
      },
      async close() {
        try {
          if (typeof t.flush === "function") await t.flush(controller);
        } catch (error) {
          errorBoth(error);
          throw error;
        }
        if (readable._state === "errored") throw readable._error;
        if (readableOpen()) readableController.close();
      },
      async abort(reason) {
        if (readableOpen()) readableController.error(reason);
        if (typeof t.cancel === "function") await t.cancel(reason);
      },
    }, writableStrategy);
    this._readable = readable;
    this._writable = writable;
    let begun;
    try {
      begun = typeof t.start === "function" ? t.start(controller) : undefined;
    } catch (error) {
      started.reject(error);
      throw error;
    }
    Promise.resolve(begun).then(() => started.resolve(), (error) => { errorBoth(error); started.reject(error); });
  }

  get readable() { return this._readable; }
  get writable() { return this._writable; }
}
Object.defineProperty(TransformStream.prototype, Symbol.toStringTag, { value: "TransformStream", configurable: true });

/// A stream of one chunk, `bytes`, then the end: a body held whole, as a stream.
export function streamOfBytes(bytes) {
  return new ReadableStream({
    start(controller) {
      if (bytes.byteLength > 0) controller.enqueue(bytes);
      controller.close();
    },
  });
}

/// Every chunk of `stream`, as one Uint8Array.
export async function readAllBytes(stream) {
  const reader = stream.getReader();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const chunk = value instanceof Uint8Array ? value : ArrayBuffer.isView(value)
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : value instanceof ArrayBuffer ? new Uint8Array(value) : null;
    if (chunk === null) throw new TypeError("a body's stream gave a chunk that is not bytes");
    chunks.push(chunk);
    length += chunk.byteLength;
  }
  reader.releaseLock();
  if (chunks.length === 1) return chunks[0].byteOffset === 0 && chunks[0].byteLength === chunks[0].buffer.byteLength ? chunks[0] : chunks[0].slice();
  const all = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) { all.set(chunk, at); at += chunk.byteLength; }
  return all;
}
