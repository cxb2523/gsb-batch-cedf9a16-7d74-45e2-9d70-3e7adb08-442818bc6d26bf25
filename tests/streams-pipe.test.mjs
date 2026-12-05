// WritableStream, TransformStream, pipeTo and pipeThrough: a sink gets each chunk once, in order, one at a time; close
// waits for the writes; an error on one side of a pipe aborts or cancels the other; a signal stops a pipe; a transform
// waits while what it made is unread.

import assert from "node:assert/strict";
import { ReadableStream, WritableStream, TransformStream } from "../src/streams.js";
import { AbortController } from "../src/abort.js";

let failed = 0;
const test = async (name, fn) => { try { await fn(); console.log("ok   " + name); } catch (e) { failed++; console.log("FAIL " + name + "\n  " + (e && e.stack || e)); } };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const source = (chunks, { fail } = {}) => new ReadableStream({
  start(controller) {
    for (const chunk of chunks) controller.enqueue(chunk);
    if (fail) controller.error(fail);
    else controller.close();
  },
});
const recorder = (options = {}) => {
  const log = [];
  const stream = new WritableStream({
    start() { log.push("start"); },
    async write(chunk) {
      log.push("write " + chunk);
      if (options.slow) await tick();
      if (options.failOn === chunk) throw new Error("sink refused " + chunk);
    },
    close() { log.push("close"); },
    abort(reason) { log.push("abort " + (reason && reason.message || reason)); },
  }, options.strategy);
  return { log, stream };
};

await test("a writer's writes reach the sink in order, one at a time, then close", async () => {
  const { log, stream } = recorder({ slow: true });
  const writer = stream.getWriter();
  assert.equal(stream.locked, true);
  assert.equal(writer.desiredSize, 1);
  const writes = [writer.write("a"), writer.write("b"), writer.write("c")];
  assert.equal(writer.desiredSize, -2);
  const closed = writer.close();
  await Promise.all([...writes, closed, writer.closed]);
  assert.deepEqual(log, ["start", "write a", "write b", "write c", "close"]);
  await assert.rejects(writer.write("d"), TypeError);
  assert.equal(writer.desiredSize, 0);
});

await test("ready waits while the queue is full", async () => {
  const { stream } = recorder({ slow: true });
  const writer = stream.getWriter();
  await writer.ready;
  writer.write("a");
  let ready = false;
  writer.ready.then(() => { ready = true; });
  await Promise.resolve();
  assert.equal(ready, false);
  await tick(); await tick();
  assert.equal(ready, true);
});

await test("a failed write errors the stream: later writes, close and closed reject with it", async () => {
  const { stream } = recorder({ failOn: "b" });
  const writer = stream.getWriter();
  await writer.write("a");
  await assert.rejects(writer.write("b"), /sink refused b/);
  await assert.rejects(writer.write("c"), /sink refused b/);
  await assert.rejects(writer.closed, /sink refused b/);
  assert.equal(writer.desiredSize, null);
});

await test("abort lets the write in flight finish, drops what is queued and asks the sink to stop", async () => {
  const { log, stream } = recorder({ slow: true });
  const writer = stream.getWriter();
  await tick();                                       // the sink has started: "a" goes straight to it
  const first = writer.write("a");
  const second = writer.write("b");
  const aborted = writer.abort(new Error("enough"));
  await first;
  await assert.rejects(second, /enough/);
  await aborted;
  await assert.rejects(writer.closed, /enough/);
  assert.deepEqual(log, ["start", "write a", "abort enough"]);
});

await test("abort before the sink has started rejects every write", async () => {
  const { log, stream } = recorder();
  const writer = stream.getWriter();
  const write = writer.write("a");
  await writer.abort("early");
  await assert.rejects(write, (reason) => reason === "early");
  assert.deepEqual(log, ["start", "abort early"]);
});

await test("releaseLock unlocks, and the old writer's promises reject", async () => {
  const { stream } = recorder();
  const writer = stream.getWriter();
  writer.releaseLock();
  assert.equal(stream.locked, false);
  await assert.rejects(writer.closed, TypeError);
  await assert.rejects(writer.write("x"), TypeError);
  const again = stream.getWriter();
  await again.write("y");
  assert.throws(() => stream.getWriter(), TypeError);
});

await test("pipeTo writes every chunk then closes, and releases both", async () => {
  const { log, stream } = recorder({ slow: true });
  const readable = source(["a", "b", "c"]);
  await readable.pipeTo(stream);
  assert.deepEqual(log, ["start", "write a", "write b", "write c", "close"]);
  assert.equal(readable.locked, false);
  assert.equal(stream.locked, false);
});

await test("pipeTo with preventClose leaves the destination open", async () => {
  const { log, stream } = recorder();
  await source(["a"]).pipeTo(stream, { preventClose: true });
  const writer = stream.getWriter();
  await writer.write("b");
  assert.deepEqual(log, ["start", "write a", "write b"]);
});

await test("a source's error aborts the destination; a destination's error cancels the source", async () => {
  const one = recorder();
  await assert.rejects(source(["a"], { fail: new Error("source broke") }).pipeTo(one.stream), /source broke/);
  assert.deepEqual(one.log, ["start", "abort source broke"]);
  const two = recorder({ failOn: "b" });
  let cancelled = null;
  const readable = new ReadableStream({
    start(controller) { for (const chunk of ["a", "b", "c"]) controller.enqueue(chunk); },
    cancel(reason) { cancelled = reason.message; },
  });
  await assert.rejects(readable.pipeTo(two.stream), /sink refused b/);
  assert.equal(cancelled, "sink refused b");
});

await test("a signal stops the pipe: the destination aborted, the source cancelled, with the signal's reason", async () => {
  const { log, stream } = recorder();
  let cancelled = null;
  const readable = new ReadableStream({
    start(controller) { controller.enqueue("a"); },
    cancel(reason) { cancelled = reason; },
  });
  const abort = new AbortController();
  const piped = readable.pipeTo(stream, { signal: abort.signal });
  await tick();
  abort.abort("stop");
  await assert.rejects(piped, (reason) => reason === "stop");
  assert.equal(cancelled, "stop");
  assert.deepEqual(log, ["start", "write a", "abort stop"]);
  await assert.rejects(source(["x"]).pipeTo(recorder().stream, { signal: AbortSignalAborted() }), (r) => r === "already");
});
function AbortSignalAborted() { const c = new AbortController(); c.abort("already"); return c.signal; }

await test("pipeTo refuses a locked source or destination, and what is not a WritableStream", async () => {
  const readable = source(["a"]);
  readable.getReader();
  await assert.rejects(readable.pipeTo(recorder().stream), TypeError);
  const { stream } = recorder();
  stream.getWriter();
  await assert.rejects(source(["a"]).pipeTo(stream), TypeError);
  await assert.rejects(source(["a"]).pipeTo({}), TypeError);
  assert.throws(() => source(["a"]).pipeThrough({}), TypeError);
});

await test("a TransformStream maps, flushes, and pipeThrough returns its readable", async () => {
  const upper = new TransformStream({
    transform(chunk, controller) { controller.enqueue(chunk.toUpperCase()); controller.enqueue("|"); },
    flush(controller) { controller.enqueue("end"); },
  });
  const out = [];
  for await (const chunk of source(["a", "b"]).pipeThrough(upper)) out.push(chunk);
  assert.deepEqual(out, ["A", "|", "B", "|", "end"]);
  const identity = new TransformStream();
  const seen = [];
  for await (const chunk of source([1, 2, 3]).pipeThrough(identity)) seen.push(chunk);
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(Object.prototype.toString.call(identity), "[object TransformStream]");
});

await test("a transform waits while its output is unread", async () => {
  const calls = [];
  const transform = new TransformStream({ transform(chunk, controller) { calls.push(chunk); controller.enqueue(chunk); } });
  const writer = transform.writable.getWriter();
  writer.write("a"); writer.write("b"); writer.write("c");
  await tick();
  assert.deepEqual(calls, ["a"]);
  const reader = transform.readable.getReader();
  assert.equal((await reader.read()).value, "a");
  await tick();
  assert.deepEqual(calls, ["a", "b"]);
});

await test("a transform's error errors both sides; terminate closes the readable and errors the writable", async () => {
  const broken = new TransformStream({ transform() { throw new Error("bad chunk"); } });
  const writer = broken.writable.getWriter();
  await assert.rejects(writer.write("x"), /bad chunk/);
  await assert.rejects(broken.readable.getReader().read(), /bad chunk/);
  const ended = new TransformStream({ transform(chunk, controller) { controller.enqueue(chunk); controller.terminate(); } });
  const w = ended.writable.getWriter();
  const r = ended.readable.getReader();
  w.write("only");
  assert.deepEqual(await r.read(), { value: "only", done: false });
  assert.deepEqual(await r.read(), { value: undefined, done: true });
  await assert.rejects(w.write("more"), TypeError);
});

await test("cancelling the readable errors the writable", async () => {
  const transform = new TransformStream();
  const writer = transform.writable.getWriter();
  await transform.readable.cancel(new Error("not wanted"));
  await assert.rejects(writer.closed, /not wanted/);
});

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("streams-pipe: all passed");
