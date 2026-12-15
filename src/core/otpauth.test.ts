import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { base32Encode } from "./base32";
import { utf8Encode } from "./encoding";
import type { OtpParams } from "./otp";
import { OtpAuthUriError, parseOtpAuthUri, serializeOtpAuthUri } from "./otpauth";

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

describe("parseOtpAuthUri", () => {
  it("parses the Key Uri Format example", () => {
    const params = parseOtpAuthUri(
      `otpauth://totp/Example:alice@google.com?secret=${SECRET}&issuer=Example`,
    );
    expect(params).toMatchObject({
      type: "totp", issuer: "Example", account: "alice@google.com",
      algorithm: "SHA1", digits: 6, period: 30,
    });
  });

  it("applies non-default parameters", () => {
    const params = parseOtpAuthUri(
      `otpauth://TOTP/ACME%20Co:john.doe%40email.com?secret=${SECRET}&issuer=ACME%20Co&algorithm=sha256&digits=8&period=60`,
    );
    expect(params).toMatchObject({
      issuer: "ACME Co", account: "john.doe@email.com", algorithm: "SHA256", digits: 8, period: 60,
    });
  });

  it("splits the label on an encoded colon", () => {
    const params = parseOtpAuthUri(`otpauth://totp/Big%3Abob?secret=${SECRET}`);
    expect(params).toMatchObject({ issuer: "Big", account: "bob" });
  });

  it("treats the issuer parameter as authoritative", () => {
    const params = parseOtpAuthUri(`otpauth://totp/Old:bob?secret=${SECRET}&issuer=new.example`);
    expect(params.issuer).toBe("new.example");
  });

  it("accepts a label without issuer", () => {
    const params = parseOtpAuthUri(`otpauth://totp/bob?secret=${SECRET}`);
    expect(params).toMatchObject({ issuer: "", account: "bob" });
  });

  it("parses HOTP with its counter", () => {
    const params = parseOtpAuthUri(`otpauth://hotp/X:y?secret=${SECRET}&counter=42`);
    expect(params).toMatchObject({ type: "hotp", counter: 42 });
  });

  it("ignores unknown parameters and the parameters of the other type", () => {
    const params = parseOtpAuthUri(
      `otpauth://totp/X:y?secret=${SECRET}&image=https%3A%2F%2Fexample.com&counter=abc&image=twice`,
    );
    expect(params.counter).toBe(0);
  });

  it("accepts short secrets, as in the Authlib documentation example", () => {
    // https://otp.authlib.org/recipes/ : a 6-byte secret ("python").
    const params = parseOtpAuthUri(
      "otpauth://totp/Typlog:lepture.com?secret=OB4XI2DPNY&issuer=Authlib&algorithm=SHA1&digits=6&period=30",
    );
    expect(params).toMatchObject({ issuer: "Authlib", account: "lepture.com", digits: 6, period: 30 });
    expect(new TextDecoder().decode(params.secret)).toBe("python");
  });

  it("accepts lowercase and padded secrets", () => {
    const params = parseOtpAuthUri(`otpauth://totp/X:y?secret=${SECRET.toLowerCase()}====`);
    expect(base32Encode(params.secret)).toBe(SECRET);
  });

  it.each([
    ["wrong scheme", `https://totp/X:y?secret=${SECRET}`],
    ["unknown type", `otpauth://motp/X:y?secret=${SECRET}`],
    ["missing secret", "otpauth://totp/X:y?issuer=X"],
    ["empty secret", "otpauth://totp/X:y?secret="],
    ["invalid secret", "otpauth://totp/X:y?secret=0189"],
    ["duplicate secret", `otpauth://totp/X:y?secret=${SECRET}&secret=${SECRET}`],
    ["duplicate issuer", `otpauth://totp/X:y?secret=${SECRET}&issuer=a&ISSUER=b`],
    ["colon in account", `otpauth://totp/X:y:z?secret=${SECRET}`],
    ["encoded colon in account", `otpauth://totp/X:y%3Az?secret=${SECRET}`],
    ["bad algorithm", `otpauth://totp/X:y?secret=${SECRET}&algorithm=MD5`],
    ["9 digits", `otpauth://totp/X:y?secret=${SECRET}&digits=9`],
    ["non-numeric digits", `otpauth://totp/X:y?secret=${SECRET}&digits=six`],
    ["zero period", `otpauth://totp/X:y?secret=${SECRET}&period=0`],
    ["negative period", `otpauth://totp/X:y?secret=${SECRET}&period=-30`],
    ["missing counter", `otpauth://hotp/X:y?secret=${SECRET}`],
    ["huge counter", `otpauth://hotp/X:y?secret=${SECRET}&counter=18446744073709551615`],
    ["a truncated escape in a name", `otpauth://totp/X%E9%E:y?secret=${SECRET}`],
    ["a malformed escape in a name", `otpauth://totp/X%E9%ZZ:y?secret=${SECRET}`],
    ["a malformed escape in the issuer", `otpauth://totp/X:y?secret=${SECRET}&issuer=%E9%G1`],
    ["an ISO-8859-1 control character", `otpauth://totp/X%85:y?secret=${SECRET}`],
    ["invalid UTF-8 outside the names", `otpauth://totp/X:y?secret=${SECRET}&digits=%E96`],
    ["fragment", `otpauth://totp/X:y?secret=${SECRET}#x`],
    ["too long", `otpauth://totp/X:y?secret=${SECRET}&x=${"a".repeat(5000)}`],
  ])("rejects %s", (_name, uri) => {
    expect(() => parseOtpAuthUri(uri)).toThrow(OtpAuthUriError);
  });

  it("only throws OtpAuthUriError on arbitrary input", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (label, query) => {
        try {
          parseOtpAuthUri(`otpauth://totp/${label}?${query}`);
        } catch (error) {
          expect(error).toBeInstanceOf(OtpAuthUriError);
        }
      }),
      { numRuns: 2000 },
    );
  });
});

describe("serializeOtpAuthUri", () => {
  const label = fc.string({ maxLength: 40 }).filter((s) => !s.includes(":") && s.trim() === s);
  const params = fc.record<OtpParams>({
    type: fc.constantFrom("totp", "hotp"),
    issuer: label,
    account: label,
    secret: fc.uint8Array({ minLength: 1, maxLength: 64 }),
    algorithm: fc.constantFrom("SHA1", "SHA256", "SHA512"),
    digits: fc.integer({ min: 6, max: 8 }),
    period: fc.integer({ min: 1, max: 86400 }),
    counter: fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER - 1 }),
  });

  it("round-trips through the parser", () => {
    fc.assert(
      fc.property(params, (input) => {
        const parsed = parseOtpAuthUri(serializeOtpAuthUri(input));
        expect(parsed).toEqual({
          ...input,
          period: input.type === "totp" ? input.period : 30,
          counter: input.type === "hotp" ? input.counter : 0,
        });
      }),
    );
  });

  it("encodes special characters in labels", () => {
    const uri = serializeOtpAuthUri({
      type: "totp", issuer: "A&B Co", account: "a b@c", secret: utf8Encode("12345678901234567890"),
      algorithm: "SHA1", digits: 6, period: 30, counter: 0,
    });
    expect(uri).toBe(
      "otpauth://totp/A%26B%20Co:a%20b%40c?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=A%26B%20Co&algorithm=SHA1&digits=6&period=30",
    );
  });
});
