// CompressionStream: what it makes in each format is what zlib (node's, as a browser's) and the adapter's own
// DecompressionStream read back -- text, bytes that do not compress, long runs, nothing at all; written whole or in
// pieces; through a pipe. A chunk that is not bytes errors it, as does a format that is not one.

import assert from "node:assert/strict";
import zlib from "node:zlib";
import { CompressionStream, DecompressionStream } from "../src/compression.js";
import { Blob } from "../src/blob.js";
import { Response } from "../src/fetch.js";

let failed = 0;
const test = async (name, fn) => { try { await fn(); console.log("ok   " + name); } catch (e) { failed++; console.log("FAIL " + name + "\n  " + (e && e.stack || e)); } };

const readAll = async (readable) => {
  const parts = [];
  for await (const chunk of readable) { assert.ok(chunk instanceof Uint8Array); parts.push(Buffer.from(chunk)); }
  return Buffer.concat(parts);
};
async function through(transform, chunks) {
  const writer = transform.writable.getWriter();
  const written = (async () => { for (const chunk of chunks) await writer.write(chunk); await writer.close(); })();
  written.catch(() => {});
  const out = await readAll(transform.readable);
  await written;
  return out;
}
const split = (bytes, size) => { const out = []; for (let i = 0; i < bytes.length; i += size) out.push(new Uint8Array(bytes.subarray(i, i + size))); return out; };

const text = Buffer.from(Array.from({ length: 20000 }, (_, i) => `score ${i % 97} level ${i % 13}\n`).join(""));
const noise = Buffer.from(Array.from({ length: 200000 }, (_, i) => (Math.imul(i + 3, 0x9e3779b1) ^ (i >>> 3) * 0x85ebca6b) >>> 24));
const runs = Buffer.alloc(150000, 7);
const node = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, "deflate-raw": zlib.inflateRawSync };

await test("each format reads back with zlib and with DecompressionStream, whole and in pieces", async () => {
  for (const format of Object.keys(node)) {
    for (const data of [text, noise, runs, Buffer.alloc(0), Buffer.from("x")]) {
      for (const size of [data.length || 1, 999, 70000]) {
        const packed = await through(new CompressionStream(format), split(data, size));
        assert.ok(node[format](packed).equals(data), `zlib reads ${format} of ${data.length} bytes in ${size}-byte chunks`);
        assert.ok((await through(new DecompressionStream(format), [packed])).equals(data), `the adapter reads it back`);
      }
    }
  }
});

await test("it compresses: text to a fraction, noise to about its size", async () => {
  const packed = await through(new CompressionStream("gzip"), [text]);
  assert.ok(packed.length < text.length / 8, `${text.length} -> ${packed.length}`);
  const raw = await through(new CompressionStream("deflate-raw"), [noise]);
  assert.ok(raw.length < noise.length * 1.01 + 64, `${noise.length} -> ${raw.length}`);
});

await test("a pipe both ways: a Blob compressed, then a Response's body decompressed", async () => {
  const compressed = new Blob([text]).stream().pipeThrough(new CompressionStream("deflate"));
  const bytes = new Uint8Array(await new Response(compressed).arrayBuffer());
  const back = new Response(bytes).body.pipeThrough(new DecompressionStream("deflate"));
  assert.equal(await new Response(back).text(), text.toString());
});

await test("the gzip and zlib wrappers are what the formats say", async () => {
  const gz = await through(new CompressionStream("gzip"), [text]);
  assert.deepEqual([...gz.subarray(0, 3)], [0x1f, 0x8b, 8]);
  assert.equal(gz.readUInt32LE(gz.length - 4), text.length);
  const z = await through(new CompressionStream("deflate"), [text]);
  assert.equal(((z[0] << 8) | z[1]) % 31, 0);
  assert.equal(z[0] & 0x0f, 8);
});

await test("a chunk that is not bytes errors the stream; a format that is not one is a TypeError", async () => {
  await assert.rejects(through(new CompressionStream("gzip"), [123]), TypeError);
  assert.throws(() => new CompressionStream("zip"), TypeError);
  assert.throws(() => new CompressionStream(), TypeError);
  assert.equal(Object.prototype.toString.call(new CompressionStream("deflate")), "[object CompressionStream]");
});

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("compression-stream: all passed");
