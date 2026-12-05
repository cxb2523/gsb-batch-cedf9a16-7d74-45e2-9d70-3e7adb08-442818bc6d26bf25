// Inflate: DEFLATE (RFC 1951) decoded as its bytes arrive, inside the zlib (RFC 1950) or gzip (RFC 1952) wrapper or
// none -- the three formats of a DecompressionStream (compression.js). The input may stop anywhere, even inside a code:
// what a block needs that has not arrived yet is decoded again from the last whole symbol (or from the block's start,
// for a block's header and the wrapper's) when the next chunk comes. Output is handed out as it is made, keeping the
// last 32 KiB a back-reference may reach. The wrapper's check value (Adler-32 or CRC-32 and the length) is verified;
// a stream that ends early, a malformed one, and bytes after its end are each a TypeError.

const WINDOW = 32768;

// The code-length code's lengths come in this order (RFC 1951 3.2.7).
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

const malformed = (what) => new TypeError(`The compressed data is invalid: ${what}.`);

/// A canonical Huffman code as a lookup table indexed by the next `bits` input bits (least significant first): each
/// entry is `symbol << 4 | length`, 0 where no code begins. `kind` is "codes" (the code-length code, which must be
/// complete), "lengths" or "distances" (which may be incomplete only as a single one-bit code, as zlib allows).
function huffman(lengths, kind) {
  const count = new Uint16Array(16);
  let bits = 0;
  for (const length of lengths) {
    if (length) { count[length]++; if (length > bits) bits = length; }
  }
  if (bits === 0) {
    if (kind === "distances") return { table: null, bits: 0 };          // a block of literals only
    throw malformed(`an empty ${kind} code`);
  }
  let left = 1;
  for (let length = 1; length <= 15; length++) {
    left = (left << 1) - count[length];
    if (left < 0) throw malformed(`an over-subscribed ${kind} code`);
  }
  if (left > 0 && (kind === "codes" || bits !== 1)) throw malformed(`an incomplete ${kind} code`);
  const next = new Uint16Array(16);
  for (let length = 1, code = 0; length <= 15; length++) {
    code = (code + count[length - 1]) << 1;
    next[length] = code;
  }
  const table = new Uint16Array(1 << bits);
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol];
    if (!length) continue;
    let code = next[length]++;
    let reversed = 0;
    for (let i = 0; i < length; i++) { reversed = (reversed << 1) | (code & 1); code >>= 1; }
    const entry = (symbol << 4) | length;
    for (let index = reversed; index < table.length; index += 1 << length) table[index] = entry;
  }
  return { table, bits };
}

let fixedCodes = null;
function fixed() {
  if (!fixedCodes) {
    const lengths = new Uint8Array(288);
    lengths.fill(8, 0, 144);
    lengths.fill(9, 144, 256);
    lengths.fill(7, 256, 280);
    lengths.fill(8, 280, 288);
    // All 32 five-bit distance codes are in the fixed code; 30 and 31 never occur in valid data.
    fixedCodes = { lengths: huffman(lengths, "lengths"), distances: huffman(new Uint8Array(32).fill(5), "distances") };
  }
  return fixedCodes;
}

let crcTable = null;
export function crc32(crc, bytes) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let c = ~crc;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

export function adler32(adler, bytes) {
  let a = adler & 0xffff;
  let b = adler >>> 16;
  for (let i = 0; i < bytes.length;) {
    const end = Math.min(i + 5552, bytes.length);                // the most bytes before a sum can overflow 32 bits
    for (; i < end; i++) { a += bytes[i]; b += a; }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// Thrown inside a step that ran out of input; the step is retried from its checkpoint when more arrives.
const NEED_INPUT = Symbol("need input");

export class Inflater {
  /// `format`: "deflate" (zlib), "gzip" or "deflate-raw".
  constructor(format) {
    this.format = format;
    this.input = new Uint8Array(0);
    this.at = 0;                     // the next input byte
    this.bits = 0;                   // bits read ahead, least significant first
    this.count = 0;                  // how many
    this.final = false;              // no more input will come
    this.state = format === "deflate-raw" ? "block" : "header";
    this.last = false;               // the block being decoded is the last
    this.lengths = null;             // the block's codes
    this.distances = null;
    this.stored = 0;                 // bytes of a stored block still to copy
    this.out = new Uint8Array(4 * WINDOW);
    this.size = 0;                   // bytes in `out`
    this.emitted = 0;                // of which handed out
    this.total = 0;                  // bytes decoded in all
    this.check = format === "gzip" ? 0 : 1;
    this.chunks = [];
  }

  /// The bytes `chunk` decodes to (zero or more chunks; they are the decoder's own).
  push(chunk) {
    if (this.state === "done") {
      if (chunk.length > 0) throw malformed("there is data after the end of the compressed stream");
      return [];
    }
    if (this.at < this.input.length) {
      const joined = new Uint8Array(this.input.length - this.at + chunk.length);
      joined.set(this.input.subarray(this.at));
      joined.set(chunk, this.input.length - this.at);
      this.input = joined;
    } else {
      this.input = chunk.slice();
    }
    this.at = 0;
    this.run();
    return this.take();
  }

  /// The end of the input: what is left of the output, or a TypeError if the stream is not complete.
  finish() {
    this.final = true;
    if (this.state !== "done") this.run();
    if (this.state !== "done") throw malformed("the compressed stream ends early");
    return this.take();
  }

  take() {
    this.emit();
    const chunks = this.chunks;
    this.chunks = [];
    return chunks;
  }

  // Each step either completes, or throws NEED_INPUT having restored the reading position to where it began.
  run() {
    for (;;) {
      const at = this.at, bits = this.bits, count = this.count;
      try {
        switch (this.state) {
          case "header": this.header(); break;
          case "block": this.blockHeader(); break;
          case "stored": this.copyStored(); break;
          case "codes": this.codes(); break;
          case "trailer": this.trailer(); break;
          case "done":
            if (this.count >= 8 || this.at < this.input.length) throw malformed("there is data after the end of the compressed stream");
            return;
        }
      } catch (thrown) {
        if (thrown !== NEED_INPUT) throw thrown;
        if (this.state !== "stored" && this.state !== "codes") { this.at = at; this.bits = bits; this.count = count; }
        if (this.final) throw malformed("the compressed stream ends early");
        return;
      }
    }
  }

  need(n) {
    while (this.count < n) {
      if (this.at >= this.input.length) throw NEED_INPUT;
      this.bits |= this.input[this.at++] << this.count;
      this.count += 8;
    }
  }

  take_bits(n) {
    this.need(n);
    const value = this.bits & ((1 << n) - 1);
    this.bits >>>= n;
    this.count -= n;
    return value;
  }

  // Whole bytes, after the bits of a partly read one are dropped: from what was read ahead first, then the input.
  align() {
    const drop = this.count & 7;
    this.bits >>>= drop;
    this.count -= drop;
  }

  byte() {
    if (this.count >= 8) {
      const value = this.bits & 0xff;
      this.bits >>>= 8;
      this.count -= 8;
      return value;
    }
    if (this.at >= this.input.length) throw NEED_INPUT;
    return this.input[this.at++];
  }

  header() {
    if (this.format === "deflate") {
      const cmf = this.byte(), flg = this.byte();
      if ((cmf & 0x0f) !== 8) throw malformed("the zlib header names a method that is not deflate");
      if ((cmf >> 4) > 7) throw malformed("the zlib header's window size is too large");
      if (((cmf << 8) | flg) % 31 !== 0) throw malformed("the zlib header's check bits are wrong");
      if (flg & 0x20) throw malformed("the zlib stream needs a preset dictionary");
    } else {
      const start = this.at;                                       // nothing is read ahead at the start
      if (this.byte() !== 0x1f || this.byte() !== 0x8b) throw malformed("the gzip header's magic number is wrong");
      if (this.byte() !== 8) throw malformed("the gzip header names a method that is not deflate");
      const flags = this.byte();
      if (flags & 0xe0) throw malformed("the gzip header sets reserved flags");
      for (let i = 0; i < 6; i++) this.byte();                    // MTIME, XFL, OS
      if (flags & 4) {
        const length = this.byte() | (this.byte() << 8);
        for (let i = 0; i < length; i++) this.byte();
      }
      if (flags & 8) while (this.byte() !== 0);                   // FNAME
      if (flags & 16) while (this.byte() !== 0);                  // FCOMMENT
      if (flags & 2) {
        const expected = crc32(0, this.input.subarray(start, this.at)) & 0xffff;
        if ((this.byte() | (this.byte() << 8)) !== expected) throw malformed("the gzip header's CRC is wrong");
      }
    }
    this.state = "block";
  }

  blockHeader() {
    const last = this.take_bits(1);
    const type = this.take_bits(2);
    if (type === 0) {
      this.align();
      const length = this.take_bits(16);
      const complement = this.take_bits(16);
      if ((length ^ 0xffff) !== complement) throw malformed("a stored block's length does not match its complement");
      this.stored = length;
      this.state = "stored";
    } else if (type === 1) {
      const codes = fixed();
      this.lengths = codes.lengths;
      this.distances = codes.distances;
      this.state = "codes";
    } else if (type === 2) {
      this.dynamicCodes();
      this.state = "codes";
    } else {
      throw malformed("a block's type is reserved");
    }
    this.last = last === 1;
  }

  dynamicCodes() {
    const literals = this.take_bits(5) + 257;
    const distances = this.take_bits(5) + 1;
    const codeLengthCount = this.take_bits(4) + 4;
    if (literals > 286 || distances > 30) throw malformed("a block declares too many codes");
    const codeLengths = new Uint8Array(19);
    for (let i = 0; i < codeLengthCount; i++) codeLengths[ORDER[i]] = this.take_bits(3);
    const code = huffman(codeLengths, "codes");
    const lengths = new Uint8Array(literals + distances);
    for (let i = 0; i < lengths.length;) {
      const symbol = this.decode(code);
      if (symbol < 16) { lengths[i++] = symbol; continue; }
      let repeat, value = 0;
      if (symbol === 16) {
        if (i === 0) throw malformed("a repeat of no previous code length");
        value = lengths[i - 1];
        repeat = 3 + this.take_bits(2);
      } else if (symbol === 17) {
        repeat = 3 + this.take_bits(3);
      } else {
        repeat = 11 + this.take_bits(7);
      }
      if (i + repeat > lengths.length) throw malformed("code lengths repeat past their end");
      lengths.fill(value, i, i + repeat);
      i += repeat;
    }
    if (lengths[256] === 0) throw malformed("a block has no end-of-block code");
    this.lengths = huffman(lengths.subarray(0, literals), "lengths");
    this.distances = huffman(lengths.subarray(literals), "distances");
  }

  // One symbol of `code`. Past the input's end the missing bits read as 0, which is still the right symbol if its code
  // is no longer than the bits there are.
  decode(code) {
    while (this.count < code.bits && this.at < this.input.length) {
      this.bits |= this.input[this.at++] << this.count;
      this.count += 8;
    }
    const entry = code.table[this.bits & ((1 << code.bits) - 1)];
    const length = entry & 15;
    if (length === 0 || length > this.count) {
      if (this.count >= code.bits) throw malformed("a code is not in the block's table");
      throw NEED_INPUT;
    }
    this.bits >>>= length;
    this.count -= length;
    return entry >> 4;
  }

  copyStored() {
    while (this.stored > 0) {
      this.room(1);
      if (this.count >= 8) {
        this.out[this.size++] = this.byte();
        this.stored--;
        this.total++;
        continue;
      }
      const available = this.input.length - this.at;
      if (available === 0) throw NEED_INPUT;
      const n = Math.min(this.stored, available, this.out.length - this.size);
      this.out.set(this.input.subarray(this.at, this.at + n), this.size);
      this.at += n;
      this.size += n;
      this.stored -= n;
      this.total += n;
    }
    this.state = this.last ? "trailer" : "block";
  }

  codes() {
    const lengths = this.lengths, distances = this.distances;
    for (;;) {
      this.room(258);
      // A symbol is decoded whole or not at all: if the input runs out inside it, the position goes back to its start.
      const at = this.at, bits = this.bits, count = this.count;
      let symbol;
      try {
        symbol = this.decode(lengths);
        if (symbol < 256) {
          this.out[this.size++] = symbol;
          this.total++;
          continue;
        }
        if (symbol === 256) break;
        symbol -= 257;
        if (symbol >= 29) throw malformed("a length code is out of range");
        const length = LENGTH_BASE[symbol] + this.take_bits(LENGTH_EXTRA[symbol]);
        if (distances.table === null) throw malformed("a length with no distance code");
        const code = this.decode(distances);
        if (code >= 30) throw malformed("a distance code is out of range");
        const distance = DISTANCE_BASE[code] + this.take_bits(DISTANCE_EXTRA[code]);
        if (distance > this.total) throw malformed("a distance reaches before the start of the output");
        const out = this.out;
        let from = this.size - distance, to = this.size;
        for (const end = to + length; to < end;) out[to++] = out[from++];
        this.size = to;
        this.total += length;
      } catch (thrown) {
        if (thrown === NEED_INPUT) { this.at = at; this.bits = bits; this.count = count; }
        throw thrown;
      }
    }
    this.state = this.last ? "trailer" : "block";
  }

  trailer() {
    this.align();
    if (this.format === "deflate-raw") { this.state = "done"; return; }
    this.emit();
    if (this.format === "deflate") {
      const expected = ((this.byte() << 24) | (this.byte() << 16) | (this.byte() << 8) | this.byte()) >>> 0;
      if (expected !== this.check) throw malformed("the zlib stream's Adler-32 does not match its data");
    } else {
      const crc = (this.byte() | (this.byte() << 8) | (this.byte() << 16) | (this.byte() << 24)) >>> 0;
      const size = (this.byte() | (this.byte() << 8) | (this.byte() << 16) | (this.byte() << 24)) >>> 0;
      if (crc !== this.check) throw malformed("the gzip stream's CRC-32 does not match its data");
      if (size !== this.total % 4294967296) throw malformed("the gzip stream's length does not match its data");
    }
    this.state = "done";
  }

  // Room for `n` more bytes: what has not been handed out is, and all but the window a distance may reach goes.
  room(n) {
    if (this.size + n <= this.out.length) return;
    this.emit();
    const keep = Math.min(this.size, WINDOW);
    this.out.copyWithin(0, this.size - keep, this.size);
    this.size = keep;
    this.emitted = keep;
  }

  emit() {
    if (this.emitted === this.size) return;
    const chunk = this.out.slice(this.emitted, this.size);
    this.emitted = this.size;
    if (this.format === "deflate") this.check = adler32(this.check, chunk);
    else if (this.format === "gzip") this.check = crc32(this.check, chunk);
    this.chunks.push(chunk);
  }
}
