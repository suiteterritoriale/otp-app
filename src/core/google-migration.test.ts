import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { base64Encode, utf8Encode } from "./encoding";
import {
  buildMigrationUris,
  MIGRATION_BATCH_SIZE,
  MigrationUriError,
  parseMigrationUri,
} from "./google-migration";
import { parseImportText } from "./import-text";
import type { OtpParams } from "./otp";

function uriFromBytes(bytes: number[]): string {
  return `otpauth-migration://offline?data=${encodeURIComponent(base64Encode(Uint8Array.from(bytes)))}`;
}

// Hand-assembled payload, independent from our encoder:
// otp_parameters { secret: "12345678901234567890", name: "ACME:bob", issuer: "",
//   algorithm: SHA256, digits: EIGHT, type: TOTP }, version 1, batch 1/1, id 7.
const SECRET = [...utf8Encode("12345678901234567890")];
const NAME = [...utf8Encode("ACME:bob")];
const OTP = [
  0x0a, SECRET.length, ...SECRET,
  0x12, NAME.length, ...NAME,
  0x1a, 0x00,
  0x20, 0x02,
  0x28, 0x02,
  0x30, 0x02,
];
const PAYLOAD = [0x0a, OTP.length, ...OTP, 0x10, 0x01, 0x18, 0x01, 0x20, 0x00, 0x28, 0x07];

describe("parseMigrationUri", () => {
  it("decodes a hand-assembled payload", () => {
    const batch = parseMigrationUri(uriFromBytes(PAYLOAD));
    expect(batch).toMatchObject({ batchSize: 1, batchIndex: 0, batchId: 7 });
    expect(batch.entries).toEqual([
      {
        type: "totp", issuer: "ACME", account: "bob", secret: Uint8Array.from(SECRET),
        algorithm: "SHA256", digits: 8, period: 30, counter: 0,
      },
    ]);
  });

  it("decodes HOTP with a counter above 2^32", () => {
    const counter = [0x80, 0x80, 0x80, 0x80, 0x20]; // 2^33
    const otp = [0x0a, SECRET.length, ...SECRET, 0x30, 0x01, 0x38, ...counter];
    const batch = parseMigrationUri(uriFromBytes([0x0a, otp.length, ...otp]));
    expect(batch.entries[0]).toMatchObject({ type: "hotp", counter: 2 ** 33 });
  });

  it.each([
    ["wrong scheme", "otpauth://offline?data=AA"],
    ["missing data", "otpauth-migration://offline?foo=bar"],
    ["duplicate data", "otpauth-migration://offline?data=AA&data=AA"],
    ["truncated", uriFromBytes(PAYLOAD.slice(0, 20))],
    ["invalid base64", "otpauth-migration://offline?data=A"],
    ["group wire type", uriFromBytes([0x0b])],
    ["truncated varint", uriFromBytes([0x10, 0xff])],
    ["varint too large", uriFromBytes([0x10, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f])],
    ["varint too long", uriFromBytes([0x10, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01])],
    ["oversized length", uriFromBytes([0x0a, 0xff, 0xff, 0x03])],
  ])("rejects %s", (_name, uri) => {
    expect(() => parseMigrationUri(uri)).toThrow(MigrationUriError);
  });

  it.each([
    ["MD5", [0x0a, 24, 0x0a, 20, ...SECRET, 0x20, 0x04]],
    ["unknown type", [0x0a, 24, 0x0a, 20, ...SECRET, 0x30, 0x03]],
    ["missing secret", [0x0a, 2, 0x30, 0x02]],
    ["empty secret", [0x0a, 4, 0x0a, 0, 0x30, 0x02]],
    ["a truncated account", [0x0a, 3, 0x0a, 5, 0x00]],
  ])("skips an account with %s and keeps the others", (_name, unusable) => {
    const batch = parseMigrationUri(uriFromBytes([0x0a, OTP.length, ...OTP, ...unusable]));
    expect(batch.entries).toHaveLength(1);
    expect(batch.invalid).toBe(1);
  });

  it("reads an account without type as TOTP", () => {
    // proto3 leaves out the zero value OTP_TYPE_UNSPECIFIED.
    expect(parseMigrationUri(uriFromBytes([0x0a, 22, 0x0a, 20, ...SECRET])).entries[0].type).toBe("totp");
  });

  it("decodes data whose '+' became spaces", () => {
    const secret = [0, 0, 0xfb, 0xef, 0xbe, 0xfb, 0xef, 0xbe];
    const body = [0x0a, secret.length, ...secret, 0x30, 0x02];
    const data = base64Encode(Uint8Array.from([0x0a, body.length, ...body]));
    expect(data).toContain("+");
    const batch = parseMigrationUri(`otpauth-migration://offline?data=${data.replace(/\+/g, " ")}`);
    expect(batch.entries[0].secret).toEqual(Uint8Array.from(secret));
  });

  it("counts unusable accounts as invalid lines in pasted text", () => {
    const md5 = uriFromBytes([0x0a, 24, 0x0a, 20, ...SECRET, 0x20, 0x04]);
    expect(parseImportText(md5)).toMatchObject({ entries: [], invalid: 1 });
    expect(parseImportText("otpauth-migration://offline?data=A")).toMatchObject({ entries: [], invalid: 1 });
  });

  it("ignores payload fields with an unexpected wire type", () => {
    const uri = uriFromBytes([0x08, 0x01, 0x1a, 0x00, 0x22, 0x00, 0x2a, 0x00]);
    expect(parseMigrationUri(uri)).toEqual({ entries: [], invalid: 0, batchSize: 1, batchIndex: 0, batchId: 0 });
  });

  it("only throws MigrationUriError on arbitrary bytes", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 300 }), (bytes) => {
        try {
          parseMigrationUri(uriFromBytes([...bytes]));
        } catch (error) {
          expect(error).toBeInstanceOf(MigrationUriError);
        }
      }),
      { numRuns: 3000 },
    );
  });
});

describe("buildMigrationUris", () => {
  const entry = (i: number): OtpParams => ({
    type: i % 2 ? "hotp" : "totp", issuer: `Issuer ${i}`, account: `user${i}@example.com`,
    secret: Uint8Array.from({ length: 20 }, (_, j) => (i + j) & 0xff),
    algorithm: "SHA512", digits: 8, period: 30, counter: i % 2 ? i * 1000 : 0,
  });

  it("round-trips in batches", () => {
    const entries = Array.from({ length: MIGRATION_BATCH_SIZE * 2 + 3 }, (_, i) => entry(i));
    const uris = buildMigrationUris(entries, 99);
    expect(uris).toHaveLength(3);
    const decoded = uris.map(parseMigrationUri);
    decoded.forEach((batch, index) => {
      expect(batch).toMatchObject({ batchSize: 3, batchIndex: index, batchId: 99 });
    });
    expect(decoded.flatMap((b) => b.entries)).toEqual(entries);
  });

  it("refuses entries Google Authenticator cannot represent", () => {
    expect(() => buildMigrationUris([{ ...entry(0), period: 60 }], 1)).toThrow(MigrationUriError);
    expect(() => buildMigrationUris([{ ...entry(0), digits: 7 }], 1)).toThrow(MigrationUriError);
  });
});
