const f64Buf = new Float64Array(1);
const u32Buf = new Uint32Array(f64Buf.buffer);

/** Fast 64-bit dual-seed string fingerprint (FNV-1a + DJB2 variant) without retaining raw text. */
export function hashString64(str: string): string {
  let h1 = 2166136261;
  let h2 = 5381;
  const len = str.length;
  for (let i = 0; i < len; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 16777619);
    h2 = Math.imul(h2, 33) ^ c;
  }
  return `${len}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

/** Non-allocating 64-bit structural hash for chart keys, DOM diffing, and analytics caches. */
export function hashValue64(value: unknown): string {
  let h1 = 2166136261;
  let h2 = 2246822519;

  const mixByte = (n: number): void => {
    h1 ^= n;
    h1 = Math.imul(h1, 16777619);
    h2 ^= Math.imul(n, 3266489917);
    h2 = Math.imul(h2, 668265263);
  };

  const mixStr = (s: string): void => {
    const len = s.length;
    mixByte(len);
    for (let i = 0; i < len; i++) {
      const c = s.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 16777619);
      h2 = Math.imul(h2 ^ c, 3266489917);
    }
    mixByte(0);
  };

  const visit = (v: unknown): void => {
    if (v === null) {
      mixByte(1);
    } else if (v === undefined) {
      mixByte(2);
    } else {
      const t = typeof v;
      if (t === 'number') {
        const n = v as number;
        if ((n | 0) === n) {
          mixByte(10);
          mixByte(n);
        } else {
          mixByte(11);
          f64Buf[0] = n;
          mixByte(u32Buf[0]);
          mixByte(u32Buf[1]);
        }
      } else if (t === 'boolean') {
        mixByte(v ? 3 : 4);
      } else if (t === 'string') {
        mixByte(5);
        mixStr(v as string);
      } else if (Array.isArray(v)) {
        const len = v.length;
        mixByte(6);
        mixByte(len);
        for (let i = 0; i < len; i++) visit(v[i]);
      } else if (v instanceof Set) {
        mixByte(12);
        mixByte(v.size);
        for (const item of v) visit(item);
      } else if (v instanceof Map) {
        mixByte(13);
        mixByte(v.size);
        for (const [k, val] of v) {
          visit(k);
          visit(val);
        }
      } else if (t === 'object') {
        mixByte(7);
        const obj = v as Record<string, unknown>;
        for (const k in obj) {
          if (Object.prototype.hasOwnProperty.call(obj, k)) {
            mixStr(k);
            visit(obj[k]);
          }
        }
        mixByte(8);
      }
    }
  };

  visit(value);
  return `${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}
