// Xáo trộn giống hệt random.Random(chuỗi).shuffle của Python 3: dùng để chọn hội thoại mẫu cùng bộ với script tinh-so-lieu-cs.py
// (cùng kỳ, cùng người thì cùng mẫu). Mersenne Twister MT19937, hạt giống kiểu chuỗi của Python ("version 2": chuỗi + SHA-512 của chuỗi).
import { createHash } from 'node:crypto';

const N = 624;
const M = 397;

function initGenrand(s: number): Uint32Array {
  const mt = new Uint32Array(N);
  mt[0] = s >>> 0;
  for (let i = 1; i < N; i++) {
    const prev = mt[i - 1]! ^ (mt[i - 1]! >>> 30);
    mt[i] = (Math.imul(1812433253, prev) + i) >>> 0;
  }
  return mt;
}

function initByArray(key: number[]): Uint32Array {
  const mt = initGenrand(19650218);
  let i = 1;
  let j = 0;
  for (let k = Math.max(N, key.length); k > 0; k--) {
    const prev = mt[i - 1]! ^ (mt[i - 1]! >>> 30);
    mt[i] = ((mt[i]! ^ Math.imul(prev, 1664525)) + key[j]! + j) >>> 0;
    i++;
    j++;
    if (i >= N) {
      mt[0] = mt[N - 1]!;
      i = 1;
    }
    if (j >= key.length) j = 0;
  }
  for (let k = N - 1; k > 0; k--) {
    const prev = mt[i - 1]! ^ (mt[i - 1]! >>> 30);
    mt[i] = ((mt[i]! ^ Math.imul(prev, 1566083941)) - i) >>> 0;
    i++;
    if (i >= N) {
      mt[0] = mt[N - 1]!;
      i = 1;
    }
  }
  mt[0] = 0x80000000;
  return mt;
}

/** Hạt giống chuỗi của Python: bytes(chuỗi) + sha512(bytes) đọc như số nguyên lớn, tách thành các từ 32 bit (thấp trước). */
function seedKey(seed: string): number[] {
  const raw = Buffer.from(seed, 'utf8');
  const big = Buffer.concat([raw, createHash('sha512').update(raw).digest()]);
  let start = 0;
  while (start < big.length - 1 && big[start] === 0) start++;
  const bytes = big.subarray(start); // đầu lớn trước
  const words: number[] = [];
  for (let end = bytes.length; end > 0; end -= 4) {
    let w = 0;
    for (let b = Math.max(0, end - 4); b < end; b++) w = (w << 8) | bytes[b]!;
    words.push(w >>> 0);
  }
  return words.length ? words : [0];
}

export class PyRandom {
  private mt: Uint32Array;
  private idx = N;

  constructor(seed: string) {
    this.mt = initByArray(seedKey(seed));
  }

  private next32(): number {
    const mt = this.mt;
    if (this.idx >= N) {
      let kk = 0;
      const mix = (a: number, b: number): number => ((a & 0x80000000) | (b & 0x7fffffff)) >>> 0;
      for (; kk < N - M; kk++) {
        const y = mix(mt[kk]!, mt[kk + 1]!);
        mt[kk] = mt[kk + M]! ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      for (; kk < N - 1; kk++) {
        const y = mix(mt[kk]!, mt[kk + 1]!);
        mt[kk] = mt[kk + M - N]! ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      const y = mix(mt[N - 1]!, mt[0]!);
      mt[N - 1] = mt[M - 1]! ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      this.idx = 0;
    }
    let y = mt[this.idx++]!;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  /** Số ngẫu nhiên 0 … n-1 (n tới 2^32), như _randbelow của Python. */
  randBelow(n: number): number {
    if (n <= 0) return 0;
    const k = 32 - Math.clz32(n);
    let r = this.next32() >>> (32 - k);
    while (r >= n) r = this.next32() >>> (32 - k);
    return r;
  }

  /** Xáo tại chỗ, đúng thuật toán random.shuffle của Python. */
  shuffle<T>(x: T[]): void {
    for (let i = x.length - 1; i >= 1; i--) {
      const j = this.randBelow(i + 1);
      [x[i], x[j]] = [x[j]!, x[i]!];
    }
  }
}
