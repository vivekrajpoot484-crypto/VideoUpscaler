const f32Buffer = new ArrayBuffer(4);
const f32View = new Float32Array(f32Buffer);
const u32View = new Uint32Array(f32Buffer);

/**
 * Convert a JS number to an IEEE-754 binary16 bit pattern (uint16)
 * using round-to-nearest-even semantics.
 */
export function float32ToFloat16Bits(value) {
  f32View[0] = value;
  const x = u32View[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  const mant = x & 0x007fffff;

  // Inf or NaN
  if (exp === 0xff) {
    return mant !== 0 ? sign | 0x7e00 : sign | 0x7c00;
  }

  let halfExp = exp - 127 + 15;

  // Overflow to Inf
  if (halfExp >= 31) {
    return sign | 0x7c00;
  }

  // Subnormal or underflow to zero
  if (halfExp <= 0) {
    if (halfExp < -10) {
      return sign;
    }
    const m = mant | 0x00800000;
    const shift = 14 - halfExp;
    let halfMant = m >>> shift;
    const rem = m & ((1 << shift) - 1);
    const halfway = 1 << (shift - 1);
    if (rem > halfway || (rem === halfway && (halfMant & 1) === 1)) {
      halfMant += 1;
    }
    return sign | halfMant;
  }

  // Normal number
  let halfMant = mant >>> 13;
  const rem = mant & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && (halfMant & 1) === 1)) {
    halfMant += 1;
    if (halfMant === 0x0400) {
      halfMant = 0;
      halfExp += 1;
      if (halfExp >= 31) {
        return sign | 0x7c00;
      }
    }
  }

  return sign | (halfExp << 10) | halfMant;
}

/**
 * Convert an IEEE-754 binary16 bit pattern (uint16) to a JS float32 number.
 */
export function float16BitsToFloat32(halfBits) {
  const h = halfBits & 0xffff;
  const sign = (h & 0x8000) << 16;
  const exp = (h >>> 10) & 0x1f;
  let mant = h & 0x03ff;

  if (exp === 0) {
    if (mant === 0) {
      u32View[0] = sign;
      return f32View[0];
    }
    let e = 1;
    while ((mant & 0x0400) === 0) {
      mant <<= 1;
      e -= 1;
    }
    mant &= 0x03ff;
    u32View[0] = sign | ((e + (127 - 15)) << 23) | (mant << 13);
    return f32View[0];
  }

  if (exp === 31) {
    u32View[0] = sign | 0x7f800000 | (mant << 13);
    return f32View[0];
  }

  u32View[0] = sign | ((exp + (127 - 15)) << 23) | (mant << 13);
  return f32View[0];
}

export const HAS_NATIVE_FLOAT16_ARRAY = typeof globalThis.Float16Array === 'function';

/**
 * Wrap a Float16 Uint16Array into the typed array representation preferred by
 * ORT Web (Float16Array if supported natively, otherwise Uint16Array).
 */
export function createFloat16Buffer(length) {
  return HAS_NATIVE_FLOAT16_ARRAY
    ? new globalThis.Float16Array(length)
    : new Uint16Array(length);
}

/**
 * Write a normalized float value into a Float16Array or Uint16Array buffer.
 */
export function writeFloat16(buffer, index, value) {
  if (HAS_NATIVE_FLOAT16_ARRAY && buffer instanceof globalThis.Float16Array) {
    buffer[index] = value;
  } else {
    buffer[index] = float32ToFloat16Bits(value);
  }
}

/**
 * Read a float value from a Float16Array or Uint16Array buffer.
 */
export function readFloat16(buffer, index) {
  if (HAS_NATIVE_FLOAT16_ARRAY && buffer instanceof globalThis.Float16Array) {
    return buffer[index];
  }
  return float16BitsToFloat32(buffer[index]);
}
