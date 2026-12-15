import { describe, expect, it } from "vitest";
import { utf8Encode } from "./encoding";
import { parsePayload, serializePayload, VAULT_TYP } from "./entries";
import { isMigrationCompatible } from "./google-migration";
import { importOtpKey, OtpParamsError, totp, validateOtpParams, type OtpParams } from "./otp";
import { OtpAuthUriError, parseOtpAuthUri, serializeOtpAuthUri } from "./otpauth";

// RFC 6238 test secret "12345678901234567890".
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

const steamParams: OtpParams = {
  type: "totp", issuer: "Steam", account: "alice", secret: utf8Encode("12345678901234567890"),
  algorithm: "SHA1", digits: 5, period: 30, counter: 0, steam: true,
};

describe("Steam Guard codes", () => {
  // Computed with pyotp 2.9.0 (MIT), pyotp.contrib.Steam.
  it.each([
    [59, "PV9M4"],
    [1111111109, "PY4YB"],
    [1234567890, "VHHQY"],
    [2000000000, "9N776"],
  ])("at %i is %s", async (time, expected) => {
    const key = await importOtpKey(steamParams.secret, "SHA1");
    expect(await totp(key, time, 30, 5, true)).toBe(expected);
  });
});

describe("Steam Guard accounts", () => {
  it.each([
    ["the issuer Steam", `otpauth://totp/Steam:alice?secret=${SECRET}&issuer=Steam`],
    ["the label prefix Steam", `otpauth://totp/steam:alice?secret=${SECRET}`],
    ["encoder=steam", `otpauth://totp/Valve:alice?secret=${SECRET}&encoder=steam`],
    ["other parameters, which Steam ignores", `otpauth://totp/Steam:alice?secret=${SECRET}&digits=8&period=60&algorithm=SHA256`],
  ])("are recognized by %s", (_name, uri) => {
    expect(parseOtpAuthUri(uri)).toMatchObject({ steam: true, digits: 5, period: 30, algorithm: "SHA1" });
  });

  it("stay standard accounts otherwise", () => {
    expect(parseOtpAuthUri(`otpauth://totp/Valve:alice?secret=${SECRET}`).steam).toBeUndefined();
  });

  it("must be time based", () => {
    expect(() => parseOtpAuthUri(`otpauth://hotp/Steam:alice?secret=${SECRET}&counter=0`)).toThrow(OtpAuthUriError);
  });

  it("round-trip through otpauth URIs and the vault payload", () => {
    const uri = serializeOtpAuthUri(steamParams);
    expect(uri).toContain("encoder=steam");
    expect(parseOtpAuthUri(uri)).toEqual(steamParams);
    const entries = [{ id: "a", params: steamParams }];
    expect(parsePayload(VAULT_TYP, serializePayload(VAULT_TYP, entries, true))).toEqual(entries);
  });

  it.each([
    { digits: 6 },
    { period: 60 },
    { algorithm: "SHA256" as const },
    { type: "hotp" as const },
  ])("reject other parameters: %o", (patch) => {
    expect(() => validateOtpParams({ ...steamParams, ...patch })).toThrow(OtpParamsError);
  });

  it("are not offered for Google Authenticator transfer", () => {
    expect(isMigrationCompatible(steamParams)).toBe(false);
  });
});
