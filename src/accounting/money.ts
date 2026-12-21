import type { Cents, CurrencyCode } from "./types.js";

/**
 * Validates that a numeric value is a safe integer representing exact cents.
 * Eliminates IEEE-754 floating-point drift and normalizes -0 to 0.
 */
export function assertCents(n: number): Cents {
  if (typeof n !== "number" || !Number.isSafeInteger(n)) {
    throw new RangeError(`Expected safe integer cents, received: ${String(n)}`);
  }
  return n === 0 ? 0 : n;
}

/**
 * Formats integer cents into a deterministic, locale-independent currency string.
 * Examples:
 * - formatCents(256070000) -> "$2,560,700.00"
 * - formatCents(-2500000) -> "-$25,000.00"
 * - formatCents(10000000, "CAD") -> "CA$100,000.00"
 */
export function formatCents(cents: Cents, currency: CurrencyCode = "USD"): string {
  const valid = assertCents(cents);
  const symbol = currency === "CAD" ? "CA$" : "$";
  const isNegative = valid < 0;
  const abs = Math.abs(valid);
  const wholeDollars = Math.floor(abs / 100);
  const fractionalCents = abs % 100;
  const wholeFormatted = wholeDollars
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const centsFormatted = fractionalCents.toString().padStart(2, "0");
  return `${isNegative ? "-" : ""}${symbol}${wholeFormatted}.${centsFormatted}`;
}

/**
 * Pure integer FX conversion using basis-point exchange rates (10000 bps = 1.0000).
 * Preserves the exact unrounded remainder in 1/10000ths of a cent so that:
 *   convertedCents * 10000 + roundingRemainderBps === cents * rateBps
 */
export function convertCents(
  cents: Cents,
  rateBps: number
): { convertedCents: Cents; roundingRemainderBps: number } {
  const validCents = assertCents(cents);
  if (typeof rateBps !== "number" || !Number.isSafeInteger(rateBps) || rateBps < 0) {
    throw new RangeError(`Expected non-negative safe integer rateBps, received: ${String(rateBps)}`);
  }

  const scaled = validCents * rateBps;
  if (Number.isSafeInteger(scaled)) {
    const rawRounded = Math.round(scaled / 10000);
    const convertedCents = assertCents(rawRounded === 0 ? 0 : rawRounded);
    const rawRemainder = scaled - convertedCents * 10000;
    const roundingRemainderBps = rawRemainder === 0 ? 0 : rawRemainder;
    return { convertedCents, roundingRemainderBps };
  }

  // Fallback to BigInt for very large values while preserving exact Math.round semantics
  const scaledBig = BigInt(validCents) * BigInt(rateBps);
  const divisor = 10000n;
  const quotient = scaledBig / divisor;
  const remainder = scaledBig % divisor;

  let roundedBig = quotient;
  if (remainder >= 5000n) {
    roundedBig = quotient + 1n;
  } else if (remainder < -5000n) {
    roundedBig = quotient - 1n;
  }

  const convertedCents = assertCents(Number(roundedBig));
  const exactRem = Number(scaledBig - roundedBig * divisor);
  const roundingRemainderBps = exactRem === 0 ? 0 : exactRem;
  return { convertedCents, roundingRemainderBps };
}

const SHA256_K: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function encodeUtf8Bytes(str: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    let codePoint = str.charCodeAt(i);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (codePoint <= 0x7f) {
      out.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      out.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      out.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    } else {
      out.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    }
  }
  return new Uint8Array(out);
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256HexPureJs(input: string): string {
  const bytes = encodeUtf8Bytes(input);
  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, highBits, false);
  view.setUint32(totalLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

/**
 * Pure-JS deterministic digest using SHA-256 (FIPS 180-4) with zero Node crypto dependencies.
 * Works identically in Node and browsers.
 */
export function computeDeterministicHash(input: string): string {
  const fullHex = sha256HexPureJs(input);
  return `sha256-sim:${fullHex.slice(0, 16)}`;
}
