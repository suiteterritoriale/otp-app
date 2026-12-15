import { describe, expect, it } from "vitest";
import { base64Encode, utf8Encode } from "./encoding";
import {
  isMigrationCompatible,
  isMigrationUri,
  MAX_MIGRATION_URI_LENGTH,
  MigrationUriError,
  parseMigrationUri,
} from "./google-migration";
import type { OtpParams } from "./otp";

const uri = (bytes: number[]) =>
  `otpauth-migration://offline?data=${encodeURIComponent(base64Encode(Uint8Array.from(bytes)))}`;
const SECRET = [...utf8Encode("12345678901234567890")];
/** One OtpParameters message holding `fields`, inside a payload. */
const payload = (...fields: number[]) => [0x0a, fields.length, ...fields];
const secretField = [0x0a, SECRET.length, ...SECRET];
const totp = [0x30, 0x02];

describe("migration payload edge cases", () => {
  it("detects migration URIs case-insensitively", () => {
    expect(isMigrationUri("OTPAUTH-MIGRATION://offline?data=x")).toBe(true);
    expect(isMigrationUri("otpauth://totp/x")).toBe(false);
  });

  it("keeps the issuer field over a name prefix", () => {
    const name = [...utf8Encode("Prefix:bob")];
    const issuer = [...utf8Encode("Real issuer")];
    const [entry] = parseMigrationUri(uri(payload(...secretField, 0x12, name.length, ...name, 0x1a, issuer.length, ...issuer, ...totp))).entries;
    expect(entry).toMatchObject({ issuer: "Real issuer", account: "bob" });
  });

  it("ignores fields sent with an unexpected wire type", () => {
    // name, issuer as varints; algorithm, digits, counter as bytes.
    const [entry] = parseMigrationUri(
      uri(payload(...secretField, 0x10, 0x01, 0x18, 0x01, 0x22, 0x00, 0x2a, 0x00, 0x3a, 0x00, ...totp)),
    ).entries;
    expect(entry).toMatchObject({ issuer: "", account: "", algorithm: "SHA1", digits: 6, counter: 0 });
  });

  it("skips fixed32 and fixed64 fields", () => {
    const [entry] = parseMigrationUri(
      uri(payload(...secretField, 0x45, 1, 2, 3, 4, 0x49, 1, 2, 3, 4, 5, 6, 7, 8, ...totp)),
    ).entries;
    expect(entry.type).toBe("totp");
  });

  it.each([
    ["a secret sent as a varint", uri(payload(0x08, 0x01, ...totp))],
    ["an unknown digit count", uri(payload(...secretField, 0x28, 0x03, ...totp))],
    ["invalid UTF-8 in the name", uri(payload(...secretField, 0x12, 0x01, 0xff, ...totp))],
    ["a colon left in the account", uri(payload(...secretField, 0x12, 0x05, ...utf8Encode("a:b:c"), ...totp))],
  ])("skips an account with %s", (_name, input) => {
    expect(parseMigrationUri(input)).toMatchObject({ entries: [], invalid: 1 });
  });

  it("reads a type sent as bytes as an unspecified type, TOTP", () => {
    expect(parseMigrationUri(uri(payload(...secretField, 0x32, 0x00))).entries[0].type).toBe("totp");
  });

  it.each([
    ["a field number 0", uri([0x00, 0x00])],
    ["an oversized URI", `otpauth-migration://offline?data=${"A".repeat(MAX_MIGRATION_URI_LENGTH)}`],
    ["bad percent-encoding", "otpauth-migration://offline?data=%E0"],
    // batch_size 2, batch_index 2
    ["a batch index past the batch size", uri([...payload(...secretField, ...totp), 0x18, 0x02, 0x20, 0x02])],
  ])("rejects %s", (_name, input) => {
    expect(() => parseMigrationUri(input)).toThrow(MigrationUriError);
  });

  it("reads a zero batch size as a single QR code", () => {
    expect(parseMigrationUri(uri([...payload(...secretField, ...totp), 0x18, 0x00]))).toMatchObject({
      batchSize: 1,
      batchIndex: 0,
    });
  });
});

describe("isMigrationCompatible", () => {
  const base: OtpParams = {
    type: "totp", issuer: "", account: "a", secret: new Uint8Array(10),
    algorithm: "SHA1", digits: 6, period: 30, counter: 0,
  };
  it.each([
    [{}, true],
    [{ digits: 8 }, true],
    [{ digits: 7 }, false],
    [{ period: 60 }, false],
    [{ type: "hotp", period: 60 }, true],
    [{ type: "hotp", digits: 7 }, false],
  ] as [Partial<OtpParams>, boolean][])("%o -> %s", (patch, expected) => {
    expect(isMigrationCompatible({ ...base, ...patch })).toBe(expected);
  });
});
