// Deflate: DEFLATE (RFC 1951) made as bytes arrive, in the zlib (RFC 1950) or gzip (RFC 1952) wrapper or none -- the
// three formats of a CompressionStream (compression.js). Input is compressed a block (64 KiB) at a time once a block and
// the longest match's look-ahead have arrived, the rest when the input ends: LZ77 over the last 32 KiB with hash chains
// and one step of lazy matching, each block written as whichever of a dynamic Huffman code, the fixed code or stored
// bytes is smallest. inflate.js reads it back; zlib (a browser's, node's) does too.

import { crc32, adler32 } from "./inflate.js";

const WINDOW = 32768;
const BLOCK = 65536;
const MIN_MATCH = 3;
const MAX_MATCH = 258;
// zlib's level 6: the candidates tried for a match, a quarter as many when one at least GOOD long is already in hand;
// a match NICE long is taken without looking further; one shorter than LAZY is checked against the next position's.
const CHAIN = 128;
const GOOD = 8;
const NICE = 128;
const LAZY = 16;
const HASH_BITS = 15;
const HASH_SIZE = 1 << HASH_BITS;

const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

// Length 3..258 -> its code's index (0..28); distance 1..32768 -> its code (0..29).
const LENGTH_CODE = new Uint8Array(MAX_MATCH + 1);
for (let code = 0; code < 29; code++) {
  const end = code === 28 ? MAX_MATCH + 1 : LENGTH_BASE[code + 1];
  for (let length = LENGTH_BASE[code]; length < end; length++) LENGTH_CODE[length] = code;
}
LENGTH_CODE[MAX_MATCH] = 28;
function distanceCode(distance) {
  let low = 0, high = 29;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (DISTANCE_BASE[mid] <= distance) low = mid; else high = mid - 1;
  }
  return low;
}

/// Code lengths for `frequencies`, none longer than `limit`: a Huffman code, its lengths limited as miniz does (the
/// longest codes folded into `limit`, then the Kraft sum brought back to 1 by lengthening the deepest shorter codes).
/// At least two symbols get a code, so the code is complete and every decoder takes it.
function codeLengths(frequencies, limit) {
  const n = frequencies.length;
  const lengths = new Uint8Array(n);
  const used = [];
  for (let symbol = 0; symbol < n; symbol++) if (frequencies[symbol] > 0) used.push(symbol);
  for (let symbol = 0; used.length < 2; symbol++) if (frequencies[symbol] === 0) used.push(symbol);
  // A Huffman tree over the used symbols (two queues: the sorted leaves and the merged nodes, both in weight order).
  const leaves = used.map((symbol) => ({ weight: Math.max(frequencies[symbol], 1), symbol, children: null }));
  leaves.sort((a, b) => a.weight - b.weight || a.symbol - b.symbol);
  const nodes = [];
  let leaf = 0, node = 0;
  const lightest = () => (node >= nodes.length || (leaf < leaves.length && leaves[leaf].weight <= nodes[node].weight) ? leaves[leaf++] : nodes[node++]);
  while (leaves.length - leaf + nodes.length - node > 1) {
    const a = lightest(), b = lightest();
    nodes.push({ weight: a.weight + b.weight, symbol: -1, children: [a, b] });
  }
  const depth = new Uint16Array(n);
  const stack = [[nodes[nodes.length - 1], 0]];
  while (stack.length) {
    const [at, d] = stack.pop();
    if (at.children) { stack.push([at.children[0], d + 1], [at.children[1], d + 1]); }
    else depth[at.symbol] = d;
  }
  // How many codes of each length, the longest folded into `limit` and the code made complete again.
  const count = new Uint32Array(Math.max(limit, 32) + 1);
  for (const symbol of used) count[Math.min(depth[symbol], count.length - 1)]++;
  for (let length = limit + 1; length < count.length; length++) { count[limit] += count[length]; count[length] = 0; }
  let total = 0;
  for (let length = limit; length > 0; length--) total += count[length] << (limit - length);
  while (total !== 1 << limit) {
    count[limit]--;
    for (let length = limit - 1; length > 0; length--) {
      if (count[length]) { count[length]--; count[length + 1] += 2; break; }
    }
    total--;
  }
  // The shortest lengths to the most frequent symbols.
  const order = used.slice().sort((a, b) => frequencies[b] - frequencies[a] || a - b);
  let at = 0;
  for (let length = 1; length <= limit; length++) for (let k = 0; k < count[length]; k++) lengths[order[at++]] = length;
  return lengths;
}

/// The canonical codes for `lengths`, bit-reversed for an LSB-first writer.
function canonical(lengths) {
  const count = new Uint16Array(16);
  for (const length of lengths) if (length) count[length]++;
  const next = new Uint16Array(16);
  for (let length = 1, code = 0; length <= 15; length++) {
    code = (code + count[length - 1]) << 1;
    next[length] = code;
  }
  const codes = new Uint16Array(lengths.length);
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol];
    if (!length) continue;
    let code = next[length]++, reversed = 0;
    for (let i = 0; i < length; i++) { reversed = (reversed << 1) | (code & 1); code >>= 1; }
    codes[symbol] = reversed;
  }
  return codes;
}

const FIXED_LENGTHS = new Uint8Array(288);
FIXED_LENGTHS.fill(8, 0, 144);
FIXED_LENGTHS.fill(9, 144, 256);
FIXED_LENGTHS.fill(7, 256, 280);
FIXED_LENGTHS.fill(8, 280, 288);
const FIXED_CODES = canonical(FIXED_LENGTHS);
const FIXED_DISTANCE_LENGTHS = new Uint8Array(30).fill(5);
const FIXED_DISTANCE_CODES = canonical(FIXED_DISTANCE_LENGTHS);

// The code lengths of a dynamic block's two codes, run-length coded with the code-length alphabet's 16, 17 and 18.
function runLengths(lengths) {
  const symbols = [];                // [symbol, extra bits value]
  for (let i = 0; i < lengths.length;) {
    const value = lengths[i];
    let run = 1;
    while (i + run < lengths.length && lengths[i + run] === value) run++;
    let left = run;
    if (value === 0) {
      while (left >= 11) { const n = Math.min(left, 138); symbols.push([18, n - 11]); left -= n; }
      if (left >= 3) { symbols.push([17, left - 3]); left = 0; }
    } else {
      symbols.push([value, 0]);
      left--;
      while (left >= 3) { const n = Math.min(left, 6); symbols.push([16, n - 3]); left -= n; }
    }
    while (left-- > 0) symbols.push([value, 0]);
    i += run;
  }
  return symbols;
}

export class Deflater {
  /// `format`: "deflate" (zlib), "gzip" or "deflate-raw".
  constructor(format) {
    this.format = format;
    this.data = new Uint8Array(WINDOW + 2 * BLOCK + MAX_MATCH);
    this.end = 0;                    // bytes in `data`: the window, then input not yet compressed
    this.at = 0;                     // the next byte to compress
    this.head = new Int32Array(HASH_SIZE).fill(-1);
    this.prev = new Int32Array(WINDOW).fill(-1);
    this.inserted = 0;               // positions below this are in the hash chains
    this.check = format === "gzip" ? 0 : 1;
    this.total = 0;
    this.out = new Uint8Array(BLOCK);
    this.size = 0;
    this.bits = 0;
    this.count = 0;
    this.started = false;
    this.done = false;
  }

  push(chunk) {
    if (this.done) throw new TypeError("The compression stream has ended.");
    this.header();
    if (this.format === "deflate") this.check = adler32(this.check, chunk);
    else if (this.format === "gzip") this.check = crc32(this.check, chunk);
    this.total += chunk.length;
    for (let offset = 0; offset < chunk.length;) {
      const n = Math.min(chunk.length - offset, this.data.length - this.end);
      this.data.set(chunk.subarray(offset, offset + n), this.end);
      this.end += n;
      offset += n;
      while (this.end - this.at >= BLOCK + MAX_MATCH) this.block(false);
      if (this.end === this.data.length) this.slide();
    }
    return this.take();
  }

  finish() {
    if (this.done) return [];
    this.header();
    this.block(true);
    this.flushBits();
    if (this.format === "deflate") {
      const c = this.check;
      this.bytes([c >>> 24, (c >>> 16) & 0xff, (c >>> 8) & 0xff, c & 0xff]);
    } else if (this.format === "gzip") {
      const c = this.check, n = this.total % 4294967296;
      this.bytes([c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, c >>> 24, n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, n >>> 24]);
    }
    this.done = true;
    return this.take();
  }

  take() {
    if (this.size === 0) return [];
    const chunk = this.out.slice(0, this.size);
    this.size = 0;
    return [chunk];
  }

  header() {
    if (this.started) return;
    this.started = true;
    if (this.format === "deflate") this.bytes([0x78, 0x9c]);   // 32 KiB window, deflate, default level; FCHECK
    else if (this.format === "gzip") this.bytes([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff]);   // no name, no time, OS unknown
  }

  // What is before the window behind `at` goes, in whole windows -- so a position's slot in `prev` (its offset modulo the
  // window) stays where it is -- and the chains move with it.
  slide() {
    const shift = (this.at - WINDOW) & ~(WINDOW - 1);
    if (shift <= 0) return;
    this.data.copyWithin(0, shift, this.end);
    this.end -= shift;
    this.at -= shift;
    this.inserted -= shift;
    for (let i = 0; i < HASH_SIZE; i++) this.head[i] = this.head[i] >= shift ? this.head[i] - shift : -1;
    for (let i = 0; i < WINDOW; i++) this.prev[i] = this.prev[i] >= shift ? this.prev[i] - shift : -1;
  }

  hash(p) {
    const d = this.data;
    return ((d[p] << 10) ^ (d[p + 1] << 5) ^ d[p + 2]) & (HASH_SIZE - 1);
  }

  insert(upTo) {
    const last = Math.min(upTo, this.end - 2);
    for (let p = this.inserted; p < last; p++) {
      const h = this.hash(p);
      this.prev[p & (WINDOW - 1)] = this.head[h];
      this.head[h] = p;
    }
    if (last > this.inserted) this.inserted = last;
  }

  // The longest earlier match for the bytes at `p`, among the chain's candidates, as `length << 16 | distance`; 0 if none
  // is at least MIN_MATCH long (or longer than `beat`).
  longest(p, beat = MIN_MATCH - 1) {
    const d = this.data;
    const max = Math.min(MAX_MATCH, this.end - p);
    if (max < MIN_MATCH || max <= beat) return 0;
    let best = beat, distance = 0;
    let candidate = this.head[this.hash(p)];
    for (let chain = beat >= GOOD ? CHAIN >> 2 : CHAIN; candidate >= 0 && chain > 0; chain--) {
      const reach = p - candidate;
      if (reach > WINDOW || reach <= 0) break;
      if (d[candidate + best] === d[p + best] && d[candidate] === d[p] && d[candidate + 1] === d[p + 1]) {
        let length = 2;
        while (length < max && d[candidate + length] === d[p + length]) length++;
        if (length > best) {
          best = length;
          distance = reach;
          if (length >= NICE || length === max) break;
        }
      }
      const next = this.prev[candidate & (WINDOW - 1)];
      if (next >= candidate) break;
      candidate = next;
    }
    return distance ? (best << 16) | distance : 0;
  }

  // One block: the input from `at` to a block's length on (to the end if `last`) as literals and matches, written in the
  // cheapest of the three block types.
  block(last) {
    const start = this.at;
    const stop = last ? this.end : Math.min(this.end, start + BLOCK);
    const tokens = [];               // a literal byte, or length << 16 | distance
    const literals = new Uint32Array(286);
    const distances = new Uint32Array(30);
    let extra = 0;
    let p = start;
    let pending = 0;                 // the match found at p while looking ahead from p - 1
    while (p < stop) {
      this.insert(p);
      const match = pending || this.longest(p);
      pending = 0;
      if (match && (match >>> 16) < LAZY && p + 1 < stop) {
        this.insert(p + 1);
        const next = this.longest(p + 1, match >>> 16);
        if (next) {
          tokens.push(this.data[p]);
          literals[this.data[p]]++;
          p++;
          pending = next;
          continue;
        }
      }
      if (match) {
        const length = match >>> 16, distance = match & 0xffff;
        tokens.push(match);
        const lc = LENGTH_CODE[length], dc = distanceCode(distance);
        literals[257 + lc]++;
        distances[dc]++;
        extra += LENGTH_EXTRA[lc] + DISTANCE_EXTRA[dc];
        p += length;
      } else {
        tokens.push(this.data[p]);
        literals[this.data[p]]++;
        p++;
      }
    }
    literals[256]++;
    this.at = p;
    this.insert(Math.min(p, this.end));
    this.write(tokens, literals, distances, extra, start, p, last);
    if (this.at > WINDOW + BLOCK) this.slide();
  }

  write(tokens, literals, distances, extra, start, end, last) {
    const lengths = codeLengths(literals, 15);
    const distanceLengths = codeLengths(distances, 15);
    let literalCount = 286;
    while (literalCount > 257 && lengths[literalCount - 1] === 0) literalCount--;
    let distanceCount = 30;
    while (distanceCount > 1 && distanceLengths[distanceCount - 1] === 0) distanceCount--;
    const all = new Uint8Array(literalCount + distanceCount);
    all.set(lengths.subarray(0, literalCount));
    all.set(distanceLengths.subarray(0, distanceCount), literalCount);
    const runs = runLengths(all);
    const runFrequencies = new Uint32Array(19);
    for (const [symbol] of runs) runFrequencies[symbol]++;
    const runCodeLengths = codeLengths(runFrequencies, 7);
    let codeLengthCount = 19;
    while (codeLengthCount > 4 && runCodeLengths[ORDER[codeLengthCount - 1]] === 0) codeLengthCount--;

    let dynamicBits = 5 + 5 + 4 + 3 * codeLengthCount + extra;
    for (const [symbol] of runs) dynamicBits += runCodeLengths[symbol] + (symbol === 16 ? 2 : symbol === 17 ? 3 : symbol === 18 ? 7 : 0);
    let fixedBits = extra;
    for (let s = 0; s < 286; s++) { dynamicBits += literals[s] * lengths[s]; fixedBits += literals[s] * FIXED_LENGTHS[s]; }
    for (let s = 0; s < 30; s++) { dynamicBits += distances[s] * distanceLengths[s]; fixedBits += distances[s] * 5; }
    const raw = end - start;
    const storedBits = ((8 - ((this.count + 3) & 7)) & 7) + 32 * Math.max(1, Math.ceil(raw / 65535)) + 8 * raw;

    if (storedBits <= dynamicBits && storedBits <= fixedBits) {
      let offset = start;
      do {
        const n = Math.min(65535, end - offset);
        this.putBits(last && offset + n === end ? 1 : 0, 1);
        this.putBits(0, 2);
        this.flushBits();
        this.bytes([n & 0xff, n >> 8, ~n & 0xff, (~n >> 8) & 0xff]);
        this.room(n);
        this.out.set(this.data.subarray(offset, offset + n), this.size);
        this.size += n;
        offset += n;
      } while (offset < end);
      return;
    }
    let codes, literalLengths, distanceCodes, distanceLengthsUsed;
    this.putBits(last ? 1 : 0, 1);
    if (fixedBits <= dynamicBits) {
      this.putBits(1, 2);
      codes = FIXED_CODES; literalLengths = FIXED_LENGTHS;
      distanceCodes = FIXED_DISTANCE_CODES; distanceLengthsUsed = FIXED_DISTANCE_LENGTHS;
    } else {
      this.putBits(2, 2);
      this.putBits(literalCount - 257, 5);
      this.putBits(distanceCount - 1, 5);
      this.putBits(codeLengthCount - 4, 4);
      for (let i = 0; i < codeLengthCount; i++) this.putBits(runCodeLengths[ORDER[i]], 3);
      const runCodes = canonical(runCodeLengths);
      for (const [symbol, value] of runs) {
        this.putBits(runCodes[symbol], runCodeLengths[symbol]);
        if (symbol === 16) this.putBits(value, 2);
        else if (symbol === 17) this.putBits(value, 3);
        else if (symbol === 18) this.putBits(value, 7);
      }
      codes = canonical(lengths); literalLengths = lengths;
      distanceCodes = canonical(distanceLengths); distanceLengthsUsed = distanceLengths;
    }
    for (const token of tokens) {
      if (token < 256) { this.putBits(codes[token], literalLengths[token]); continue; }
      const length = token >>> 16, distance = token & 0xffff;
      const lc = LENGTH_CODE[length], dc = distanceCode(distance);
      this.putBits(codes[257 + lc], literalLengths[257 + lc]);
      if (LENGTH_EXTRA[lc]) this.putBits(length - LENGTH_BASE[lc], LENGTH_EXTRA[lc]);
      this.putBits(distanceCodes[dc], distanceLengthsUsed[dc]);
      if (DISTANCE_EXTRA[dc]) this.putBits(distance - DISTANCE_BASE[dc], DISTANCE_EXTRA[dc]);
    }
    this.putBits(codes[256], literalLengths[256]);
  }

  room(n) {
    if (this.size + n <= this.out.length) return;
    const grown = new Uint8Array(Math.max(this.out.length * 2, this.size + n));
    grown.set(this.out.subarray(0, this.size));
    this.out = grown;
  }

  bytes(list) {
    this.room(list.length);
    for (const b of list) this.out[this.size++] = b;
  }

  putBits(value, n) {
    this.bits |= value << this.count;
    this.count += n;
    if (this.count >= 16) {
      this.room(2);
      this.out[this.size++] = this.bits & 0xff;
      this.out[this.size++] = (this.bits >>> 8) & 0xff;
      this.bits >>>= 16;
      this.count -= 16;
    }
  }

  // The bits of a partly written byte, padded with zeros to the byte's end.
  flushBits() {
    while (this.count > 0) {
      this.room(1);
      this.out[this.size++] = this.bits & 0xff;
      this.bits >>>= 8;
      this.count = Math.max(0, this.count - 8);
    }
    this.bits = 0;
  }
}
