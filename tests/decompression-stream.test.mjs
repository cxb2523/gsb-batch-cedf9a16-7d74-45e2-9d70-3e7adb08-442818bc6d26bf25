// DecompressionStream: gzip, deflate (zlib) and deflate-raw as node's zlib makes them -- stored, fixed and dynamic
// blocks, whole or a byte at a time -- through the two ways engines use it (a Blob's stream piped through it,
// PlayCanvas; a Response's body, melonJS), and the errors: malformed data, an early end, data after the end, a wrong
// check value, a chunk that is not bytes, a format that is not one.

import assert from "node:assert/strict";
import zlib from "node:zlib";

globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => ({ width: 0, height: 0, getContext: () => ({}), toDataURL: () => "data:," }),
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
};
await import("../src/index.js");
// Node has its own streams, Blob, Response and DecompressionStream, which the adapter leaves alone, so the adapter's are
// imported.
const { DecompressionStream } = await import("../src/compression.js");
const { Blob } = await import("../src/blob.js");
const { Response } = await import("../src/fetch.js");

let failed = 0;
const test = async (name, fn) => { try { await fn(); console.log("ok   " + name); } catch (e) { failed++; console.log("FAIL " + name + "\n  " + (e && e.stack || e)); } };

const encoders = { gzip: zlib.gzipSync, deflate: zlib.deflateSync, "deflate-raw": zlib.deflateRawSync };
const text = Buffer.from(Array.from({ length: 3000 }, (_, i) => `line ${i}: ${"abcdefgh".slice(i % 8)}\n`).join(""));
const noise = Buffer.alloc(70000);
for (let i = 0; i < noise.length; i++) noise[i] = (Math.imul(i + 1, 2654435761) >>> 11) & 255;

// Write `chunks` to a DecompressionStream and read all it gives.
async function inflate(format, chunks) {
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  const written = (async () => { for (const chunk of chunks) await writer.write(chunk); await writer.close(); })();
  written.catch(() => {});
  const parts = [];
  const reader = ds.readable.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    assert.ok(value instanceof Uint8Array && value.length > 0, "each chunk is a non-empty Uint8Array");
    parts.push(Buffer.from(value));
  }
  await written;
  return Buffer.concat(parts);
}
const split = (bytes, size) => { const out = []; for (let i = 0; i < bytes.length; i += size) out.push(new Uint8Array(bytes.subarray(i, i + size))); return out; };

await test("each format, stored, fixed and dynamic blocks, whole and split anywhere", async () => {
  for (const [format, encode] of Object.entries(encoders)) {
    for (const [data, options] of [[text, { level: 0 }], [text, { strategy: zlib.constants.Z_FIXED }], [text, {}], [noise, { level: 9 }], [Buffer.alloc(0), {}]]) {
      const packed = encode(data, options);
      for (const size of [packed.length || 1, 1, 3, 1000]) {
        const out = await inflate(format, split(packed, size));
        assert.ok(out.equals(data), `${format} ${JSON.stringify(options)} in ${size}-byte chunks`);
      }
    }
  }
});

await test("a gzip header's name, comment, extra field and header CRC are read past", async () => {
  // FLG = FHCRC | FEXTRA | FNAME | FCOMMENT; the header CRC is the low 16 bits of the header's CRC-32.
  const body = zlib.deflateRawSync(text);
  const head = [0x1f, 0x8b, 8, 0x1e, 0, 0, 0, 0, 0, 3, 4, 0, 1, 2, 3, 4, ...Buffer.from("name.txt\0comment\0")];
  const { crc32 } = await import("../src/inflate.js");
  const crc = crc32(0, Uint8Array.from(head)) & 0xffff;
  const tail = Buffer.alloc(8);
  tail.writeUInt32LE(crc32(0, text), 0);
  tail.writeUInt32LE(text.length, 4);
  const packed = Buffer.concat([Buffer.from([...head, crc & 0xff, crc >> 8]), body, tail]);
  assert.ok((await inflate("gzip", split(packed, 5))).equals(text));
  assert.ok(zlib.gunzipSync(packed).equals(text), "node agrees the stream is valid");
});

await test("PlayCanvas's shape: a Blob's stream piped through deflate-raw, read by a Response", async () => {
  const compressed = new Uint8Array(zlib.deflateRawSync(text));
  const out = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const bytes = Buffer.from(await new Response(out).arrayBuffer());
  assert.ok(bytes.equals(text));
});

await test("melonJS's shape: a Response's body piped through deflate", async () => {
  const stream = new Response(new Uint8Array(zlib.deflateSync(noise))).body.pipeThrough(new DecompressionStream("deflate"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  assert.ok(Buffer.from(bytes).equals(noise));
});

await test("an ArrayBuffer and any view are bytes; anything else errors both sides", async () => {
  const packed = zlib.gzipSync(text);
  const view = new DataView(packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.length));
  assert.ok((await inflate("gzip", [view])).equals(text));
  assert.ok((await inflate("gzip", [new Uint8Array(packed).buffer])).equals(text));
  await assert.rejects(inflate("gzip", ["not bytes"]), TypeError);
});

await test("malformed data, an early end and data after the end are TypeErrors", async () => {
  const packed = zlib.deflateSync(text);
  await assert.rejects(inflate("deflate", [packed.subarray(0, packed.length - 3)]), /ends early/);
  await assert.rejects(inflate("deflate", [packed, new Uint8Array([0])]), /after the end/);
  await assert.rejects(inflate("deflate-raw", [zlib.deflateRawSync(text), new Uint8Array([1, 2])]), /after the end/);
  await assert.rejects(inflate("gzip", [Buffer.concat([zlib.gzipSync(text), zlib.gzipSync(text)])]), /after the end/);
  const corrupt = Buffer.from(packed);
  corrupt[corrupt.length - 1] ^= 1;
  await assert.rejects(inflate("deflate", [corrupt]), /Adler-32/);
  const gz = zlib.gzipSync(text);
  gz[gz.length - 5] ^= 1;
  await assert.rejects(inflate("gzip", [gz]), /CRC-32/);
  await assert.rejects(inflate("gzip", [packed]), /magic number/);
  await assert.rejects(inflate("deflate", [zlib.gzipSync(text)]), /zlib header/);
  await assert.rejects(inflate("deflate-raw", [new Uint8Array([0xff, 0xff])]), TypeError);
  await assert.rejects(inflate("deflate", []), /ends early/);
  // A distance before the output's start: a fixed block whose first symbol is a match.
  await assert.rejects(inflate("deflate-raw", [new Uint8Array([0x03, 0x02, 0x00])]), /before the start/);
});

await test("corrupted or arbitrary input is a TypeError or some output, never another exception", async () => {
  const { Inflater } = await import("../src/inflate.js");
  let seed = 12345;
  const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296;
  for (const [format, encode] of Object.entries(encoders)) {
    const good = encode(text);
    for (let k = 0; k < 300; k++) {
      const bad = Buffer.from(good);
      for (let f = 1 + Math.floor(random() * 3); f > 0; f--) bad[Math.floor(random() * bad.length)] ^= 1 << Math.floor(random() * 8);
      const junk = new Uint8Array(1 + Math.floor(random() * 200)).map(() => random() * 256);
      for (const input of [bad, junk]) {
        try {
          const inflater = new Inflater(format);
          const step = 1 + Math.floor(random() * 200);
          for (let i = 0; i < input.length; i += step) inflater.push(new Uint8Array(input.subarray(i, i + step)));
          inflater.finish();
        } catch (error) {
          assert.ok(error instanceof TypeError, `${format}: ${error && error.stack}`);
        }
      }
    }
  }
});

await test("the format is checked, and the stream is what it says", () => {
  assert.throws(() => new DecompressionStream("br"), TypeError);
  assert.throws(() => new DecompressionStream(), TypeError);
  const ds = new DecompressionStream("gzip");
  assert.equal(Object.prototype.toString.call(ds), "[object DecompressionStream]");
  assert.equal(typeof ds.readable.getReader, "function");
  assert.equal(typeof ds.writable.getWriter, "function");
});

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("decompression-stream: all passed");
