// RFC 4648 base32 (standard alphabet).

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const LOOKUP: Record<string, number> = Object.fromEntries(
  [...ALPHABET].map((c, i) => [c, i]),
);

export class Base32Error extends Error {}

/**
 * Decodes base32. Lenient on what real-world otpauth URIs contain: case,
 * spaces, dashes and trailing "=" padding are accepted. Any other character
 * is an error. Leftover bits are dropped even when not zero, as Google
 * Authenticator and pyotp do: generators that pick random characters (26
 * characters for 128 bits) produce them.
 */
export function base32Decode(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/[\s-]/g, "").replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 5) / 8));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const char of clean) {
    const value = LOOKUP[char];
    if (value === undefined) {
      throw new Base32Error("Invalid base32 character");
    }
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (buffer >> bits) & 0xff;
    }
    buffer &= (1 << bits) - 1;
  }
  // 1, 3 or 6 trailing characters can never come from a whole number of bytes.
  if ([1, 3, 6].includes(clean.length % 8)) {
    throw new Base32Error("Invalid base32 length");
  }
  return out;
}

/** Encodes to base32 without padding, as the otpauth format expects. */
export function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) {
    out += ALPHABET[(buffer << (5 - bits)) & 31];
  }
  return out;
}
