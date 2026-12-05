// CompressionStream and DecompressionStream (Compression Streams): TransformStreams between bytes and their "gzip",
// "deflate" (zlib) or "deflate-raw" compression. PlayCanvas inflates a zip's entries through one
// (`new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))`), melonJS an Aseprite file's cels
// (`response.body.pipeThrough(new DecompressionStream("deflate"))`); a game compresses its save the other way. Each
// chunk written must be a BufferSource. Decompressed output comes as it is decoded (inflate.js); compressed output a
// block at a time and the rest at the end (deflate.js). Malformed data, an early end, and data after the end are
// TypeErrors that error both sides.

import { TransformStream } from "./streams.js";
import { Inflater } from "./inflate.js";
import { Deflater } from "./deflate.js";

const FORMATS = ["deflate", "deflate-raw", "gzip"];

function bytesOf(chunk, kind) {
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  throw new TypeError(`Failed to execute 'write' on '${kind}': The provided value is not of type '(ArrayBuffer or ArrayBufferView)'.`);
}

function formatOf(kind, count, format) {
  if (count < 1) throw new TypeError(`Failed to construct '${kind}': 1 argument required, but only 0 present.`);
  const name = String(format);
  if (!FORMATS.includes(name)) {
    throw new TypeError(`Failed to construct '${kind}': The provided value '${name}' is not a valid enum value of type CompressionFormat.`);
  }
  return name;
}

// The TransformStream over a coder's push (each chunk's bytes) and finish (the end).
function transformOver(coder, kind) {
  const enqueue = (controller, chunks) => { for (const chunk of chunks) controller.enqueue(chunk); };
  return new TransformStream({
    transform(chunk, controller) { enqueue(controller, coder.push(bytesOf(chunk, kind))); },
    flush(controller) { enqueue(controller, coder.finish()); },
  });
}

export class CompressionStream {
  constructor(format) {
    this._transform = transformOver(new Deflater(formatOf("CompressionStream", arguments.length, format)), "CompressionStream");
  }

  get readable() { return this._transform.readable; }
  get writable() { return this._transform.writable; }
}
Object.defineProperty(CompressionStream.prototype, Symbol.toStringTag, { value: "CompressionStream", configurable: true });

export class DecompressionStream {
  constructor(format) {
    this._transform = transformOver(new Inflater(formatOf("DecompressionStream", arguments.length, format)), "DecompressionStream");
  }

  get readable() { return this._transform.readable; }
  get writable() { return this._transform.writable; }
}
Object.defineProperty(DecompressionStream.prototype, Symbol.toStringTag, { value: "DecompressionStream", configurable: true });
