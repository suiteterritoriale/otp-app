import { createHmac } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { utf8Encode } from "./encoding";
import {
  hotp,
  importOtpKey,
  OtpParamsError,
  totp,
  totpRemaining,
  validateOtpParams,
  type OtpAlgorithm,
  type OtpParams,
} from "./otp";

describe("HOTP, RFC 4226 appendix D", () => {
  const expected = [
    "755224", "287082", "359152", "969429", "338314",
    "254676", "287922", "162583", "399871", "520489",
  ];
  it.each(expected.map((code, counter) => [counter, code]))("counter %i gives %s", async (counter, code) => {
    const key = await importOtpKey(utf8Encode("12345678901234567890"), "SHA1");
    expect(await hotp(key, counter as number, 6)).toBe(code);
  });
});

describe("TOTP, RFC 6238 appendix B", () => {
  const seeds: Record<OtpAlgorithm, string> = {
    SHA1: "12345678901234567890",
    SHA256: "12345678901234567890123456789012",
    SHA512: "1234567890123456789012345678901234567890123456789012345678901234",
  };
  const vectors: [number, string, OtpAlgorithm][] = [
    [59, "94287082", "SHA1"], [59, "46119246", "SHA256"], [59, "90693936", "SHA512"],
    [1111111109, "07081804", "SHA1"], [1111111109, "68084774", "SHA256"], [1111111109, "25091201", "SHA512"],
    [1111111111, "14050471", "SHA1"], [1111111111, "67062674", "SHA256"], [1111111111, "99943326", "SHA512"],
    [1234567890, "89005924", "SHA1"], [1234567890, "91819424", "SHA256"], [1234567890, "93441116", "SHA512"],
    [2000000000, "69279037", "SHA1"], [2000000000, "90698825", "SHA256"], [2000000000, "38618901", "SHA512"],
    [20000000000, "65353130", "SHA1"], [20000000000, "77737706", "SHA256"], [20000000000, "47863826", "SHA512"],
  ];
  it.each(vectors)("time %i gives %s with %s", async (time, code, algorithm) => {
    const key = await importOtpKey(utf8Encode(seeds[algorithm]), algorithm);
    expect(await totp(key, time, 30, 8)).toBe(code);
  });
});

describe("HOTP against node:crypto", () => {
  // Independent implementation of RFC 4226, used to cover counters above
  // 2^32 and every algorithm/digits combination.
  function reference(secret: Uint8Array, counter: bigint, algorithm: OtpAlgorithm, digits: number): string {
    const message = Buffer.alloc(8);
    message.writeBigUInt64BE(counter);
    const mac = createHmac(algorithm.toLowerCase(), secret).update(message).digest();
    const offset = mac[mac.length - 1] & 0xf;
    const binary = mac.readUInt32BE(offset) & 0x7fffffff;
    return String(binary % 10 ** digits).padStart(digits, "0");
  }

  it("matches for random inputs", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uint8Array({ minLength: 1, maxLength: 64 }),
        fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
        fc.constantFrom<OtpAlgorithm>("SHA1", "SHA256", "SHA512"),
        fc.integer({ min: 6, max: 8 }),
        async (secret, counter, algorithm, digits) => {
          const key = await importOtpKey(secret, algorithm);
          expect(await hotp(key, counter, digits)).toBe(reference(secret, BigInt(counter), algorithm, digits));
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("TOTP helpers", () => {
  it("computes the remaining seconds", () => {
    expect(totpRemaining(0, 30)).toBe(30);
    expect(totpRemaining(29.9, 30)).toBe(1);
    expect(totpRemaining(30, 30)).toBe(30);
  });

  it("keys are not extractable", async () => {
    const key = await importOtpKey(new Uint8Array(20), "SHA1");
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
  });
});

describe("validateOtpParams", () => {
  const base: OtpParams = {
    type: "totp", issuer: "Example", account: "alice", secret: new Uint8Array(20),
    algorithm: "SHA1", digits: 6, period: 30, counter: 0,
  };
  it("accepts valid parameters", () => {
    expect(() => validateOtpParams(base)).not.toThrow();
  });
  it.each([
    { secret: new Uint8Array(0) },
    { secret: new Uint8Array(129) },
    { digits: 5 },
    { digits: 9 },
    { period: 0 },
    { period: 1.5 },
    { counter: -1 },
    { counter: 2 ** 53 },
    // The next value could not be stored after the first code.
    { counter: Number.MAX_SAFE_INTEGER },
    { algorithm: "MD5" as OtpAlgorithm },
    { issuer: "x".repeat(257) },
  ])("rejects %o", (patch) => {
    expect(() => validateOtpParams({ ...base, ...patch })).toThrow(OtpParamsError);
  });
});
