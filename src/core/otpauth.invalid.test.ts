import { describe, expect, it } from "vitest";
import type { OtpParams, OtpType } from "./otp";
import { OtpParamsError, hotp, importOtpKey, validateOtpParams } from "./otp";
import { OtpAuthUriError, parseOtpAuthUri, serializeOtpAuthUri } from "./otpauth";
import { ProtobufError, ProtobufWriter } from "./protobuf";

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

describe("otpauth parsing edge cases", () => {
  it.each([
    ["no label at all", "otpauth://totp"],
    ["no query string", "otpauth://totp/X:y"],
    ["a secret parameter without value", "otpauth://totp/X:y?secret"],
    ["a secret made only of padding", "otpauth://totp/X:y?secret====="],
    ["an over-long issuer", `otpauth://totp/X:y?secret=${SECRET}&issuer=${"a".repeat(300)}`],
    // It could not be written back: serializeOtpAuthUri refuses it.
    ["a colon in the issuer parameter", `otpauth://totp/y?secret=${SECRET}&issuer=A%3AB`],
    ["a colon in the issuer parameter with a label prefix", `otpauth://totp/X:y?secret=${SECRET}&issuer=A:B`],
  ])("rejects %s", (_name, uri) => {
    expect(() => parseOtpAuthUri(uri)).toThrow(OtpAuthUriError);
  });

  it.each([
    `otpauth://totp/Steam:alice?secret=${SECRET}&issuer=Steam`,
    `otpauth://totp/alice?secret=${SECRET}&encoder=steam`,
  ])("does not turn a Steam Guard account into a numeric TOTP: %s", (uri) => {
    expect(parseOtpAuthUri(uri)).toMatchObject({ steam: true, digits: 5 });
  });

  it.each([
    ["SHA-1", "SHA1"],
    ["SHA-256", "SHA256"],
    ["sha_512", "SHA512"],
    ["", "SHA1"],
  ])("reads algorithm=%s as %s", (raw, expected) => {
    expect(parseOtpAuthUri(`otpauth://totp/X:y?secret=${SECRET}&algorithm=${raw}`).algorithm).toBe(expected);
  });

  it("reads a form-encoded issuer through the label, keeps a real plus", () => {
    expect(parseOtpAuthUri(`otpauth://totp/ACME%20Co:alice?secret=${SECRET}&issuer=ACME+Co`).issuer).toBe("ACME Co");
    expect(parseOtpAuthUri(`otpauth://totp/Canal%2B:alice?secret=${SECRET}&issuer=Canal%2B`).issuer).toBe("Canal+");
    expect(parseOtpAuthUri(`otpauth://totp/alice?secret=${SECRET}&issuer=A+B`).issuer).toBe("A+B");
  });

  it("accepts a 26-character secret with non-zero trailing bits", () => {
    expect(parseOtpAuthUri("otpauth://totp/X:y?secret=JBSWY3DPEHPK3PXPJBSWY3DPEX").secret).toHaveLength(16);
  });

  it("reads names that are not UTF-8 as ISO-8859-1", () => {
    expect(parseOtpAuthUri(`otpauth://totp/Soci%E9t%E9:%C9lodie?secret=${SECRET}`)).toMatchObject({
      issuer: "Société",
      account: "Élodie",
    });
    expect(parseOtpAuthUri(`otpauth://totp/x:alice?secret=${SECRET}&issuer=Caf%E9`).issuer).toBe("Café");
    // Valid UTF-8 is not affected.
    expect(parseOtpAuthUri(`otpauth://totp/Soci%C3%A9t%C3%A9:a?secret=${SECRET}`).issuer).toBe("Société");
  });

  it("ignores empty query segments", () => {
    expect(parseOtpAuthUri(`otpauth://totp/X:y?&secret=${SECRET}&&`).account).toBe("y");
  });
});

describe("otpauth serialization edge cases", () => {
  const params: OtpParams = {
    type: "totp", issuer: "A", account: "b", secret: new Uint8Array(10),
    algorithm: "SHA1", digits: 6, period: 30, counter: 0,
  };
  it("refuses a colon in a label component", () => {
    expect(() => serializeOtpAuthUri({ ...params, issuer: "A:B" })).toThrow(OtpAuthUriError);
    expect(() => serializeOtpAuthUri({ ...params, account: "b:c" })).toThrow(OtpAuthUriError);
  });

  it("writes a label without issuer prefix when there is no issuer", () => {
    expect(serializeOtpAuthUri({ ...params, issuer: "" })).toMatch(/^otpauth:\/\/totp\/b\?secret=/);
  });
});

describe("OTP parameter edge cases", () => {
  it("rejects an unknown OTP type", () => {
    expect(() =>
      validateOtpParams({
        type: "motp" as OtpType, issuer: "", account: "", secret: new Uint8Array(10),
        algorithm: "SHA1", digits: 6, period: 30, counter: 0,
      }),
    ).toThrow(OtpParamsError);
  });

  it("refuses a negative or fractional HOTP counter", async () => {
    const key = await importOtpKey(new Uint8Array(20), "SHA1");
    await expect(hotp(key, -1, 6)).rejects.toThrow(OtpParamsError);
    await expect(hotp(key, 1.5, 6)).rejects.toThrow(OtpParamsError);
  });
});

describe("protobuf writer", () => {
  it("refuses values that cannot be encoded as varints", () => {
    expect(() => new ProtobufWriter().writeVarint(1, -1)).toThrow(ProtobufError);
    expect(() => new ProtobufWriter().writeVarint(1, 2 ** 53)).toThrow(ProtobufError);
  });
});
