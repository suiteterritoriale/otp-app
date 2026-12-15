import { describe, expect, it } from "vitest";
import { utf8Encode } from "./encoding";
import { buildMigrationUris } from "./google-migration";
import { parseImportText } from "./import-text";
import { serializeOtpAuthUri } from "./otpauth";
import type { OtpParams } from "./otp";

const PARAMS: OtpParams = {
  type: "totp", issuer: "Example", account: "alice", secret: utf8Encode("12345678901234567890"),
  algorithm: "SHA1", digits: 6, period: 30, counter: 0,
};

describe("parseImportText", () => {
  it("reads otpauth and migration URIs, one per line", () => {
    const text = [
      serializeOtpAuthUri(PARAMS),
      "",
      "  # a comment  ",
      buildMigrationUris([{ ...PARAMS, account: "bob" }], 1)[0],
      "otpauth://totp/broken?secret=0",
    ].join("\r\n");
    const result = parseImportText(text);
    expect(result.entries.map((e) => e.account)).toEqual(["alice", "bob"]);
    expect(result.batches).toHaveLength(1);
    // Only the broken otpauth line: the comment is not an account.
    expect(result.invalid).toBe(1);
  });

  it("does not count plain text as invalid accounts", () => {
    expect(parseImportText("hello\nhttps://example.com")).toEqual({ entries: [], batches: [], invalid: 0 });
  });

  it("refuses oversized input", () => {
    expect(parseImportText("x".repeat(1024 * 1024 + 1))).toEqual({ entries: [], batches: [], invalid: 1 });
  });
});
