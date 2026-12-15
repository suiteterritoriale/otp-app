import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  base64Decode,
  base64Encode,
  base64UrlDecode,
  base64UrlEncode,
  concatBytes,
  EncodingError,
  utf8Decode,
} from "./encoding";

describe("base64url", () => {
  it("round-trips arbitrary bytes", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 100 }), (bytes) => {
        expect(base64UrlDecode(base64UrlEncode(bytes))).toEqual(bytes);
      }),
    );
  });

  it.each([
    ["padding", "AA=="],
    ["the standard alphabet", "+/8"],
    ["an impossible length", "A"],
    ["non-zero trailing bits", "AB"],
  ])("rejects %s", (_name, input) => {
    expect(() => base64UrlDecode(input)).toThrow(EncodingError);
  });
});

describe("base64", () => {
  it("round-trips", () => {
    expect(base64Decode(base64Encode(new Uint8Array([0, 255, 128])))).toEqual(new Uint8Array([0, 255, 128]));
  });

  it("rejects invalid input", () => {
    expect(() => base64Decode("@@@")).toThrow(EncodingError);
  });
});

describe("utf8 and bytes", () => {
  it("refuses invalid UTF-8 instead of replacing it", () => {
    expect(() => utf8Decode(new Uint8Array([0xff]))).toThrow();
  });

  it("concatenates", () => {
    expect(concatBytes(new Uint8Array([1]), new Uint8Array(0), new Uint8Array([2, 3]))).toEqual(new Uint8Array([1, 2, 3]));
  });
});
