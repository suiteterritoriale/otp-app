import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, Base32Error } from "./base32";
import { utf8Decode, utf8Encode } from "./encoding";

// RFC 4648 section 10 test vectors.
const VECTORS: [string, string][] = [
  ["", ""],
  ["f", "MY"],
  ["fo", "MZXQ"],
  ["foo", "MZXW6"],
  ["foob", "MZXW6YQ"],
  ["fooba", "MZXW6YTB"],
  ["foobar", "MZXW6YTBOI"],
];

describe("base32", () => {
  it.each(VECTORS)("encodes %j as %s", (plain, encoded) => {
    expect(base32Encode(utf8Encode(plain))).toBe(encoded);
    expect(utf8Decode(base32Decode(encoded))).toBe(plain);
  });

  it("accepts padding, lowercase, spaces and dashes", () => {
    expect(utf8Decode(base32Decode("MZXW6YQ="))).toBe("foob");
    expect(utf8Decode(base32Decode("mzxw 6ytb-oi======"))).toBe("foobar");
  });

  it("rejects characters outside the alphabet", () => {
    expect(() => base32Decode("MZXW1")).toThrow(Base32Error);
    expect(() => base32Decode("MZ=XW")).toThrow(Base32Error);
  });

  it("rejects impossible lengths", () => {
    expect(() => base32Decode("M")).toThrow(Base32Error);
    expect(() => base32Decode("MZX")).toThrow(Base32Error);
    expect(() => base32Decode("MZXW6Y")).toThrow(Base32Error);
  });

  it("drops non-zero trailing bits, as other authenticators do", () => {
    // "MZ" is canonical for "f"; "M3" carries extra set bits.
    expect(base32Decode("M3")).toEqual(base32Decode("MZ"));
    // 26 random characters, as RobThree/TwoFactorAuth or pyotp generate them.
    expect(base32Decode("JBSWY3DPEHPK3PXPJBSWY3DPEX")).toEqual(base32Decode("JBSWY3DPEHPK3PXPJBSWY3DPEU"));
  });

  it("round-trips arbitrary bytes", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 200 }), (bytes) => {
        expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
      }),
    );
  });

  it("only throws Base32Error on arbitrary input", () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        try {
          base32Decode(text);
        } catch (error) {
          expect(error).toBeInstanceOf(Base32Error);
        }
      }),
    );
  });
});
