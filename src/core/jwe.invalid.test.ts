// Hostile or malformed JWE inputs, and misuse of the wrap/unwrap helpers.

import { describe, expect, it } from "vitest";
import { base64UrlEncode, randomBytes, utf8Encode } from "./encoding";
import {
  a256gcmkwRecipient,
  a256gcmkwUnwrap,
  a256gcmkwWrapper,
  a256kwUnwrap,
  encryptContent,
  encryptJwe,
  importCek,
  JweError,
  MAX_CIPHERTEXT_BYTES,
  parseJwe,
  pbes2Unwrap,
  pbes2Wrapper,
  readA256gcmkw,
  type JweRecipient,
} from "./jwe";

const HEADER = { enc: "A256GCM" };
const b64 = (text: string) => base64UrlEncode(utf8Encode(text));

async function gcmKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", randomBytes(32), "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function validJwe(): Promise<Record<string, unknown>> {
  const { jwe } = await encryptJwe(HEADER, [pbes2Wrapper(utf8Encode("pw"), 1000)], utf8Encode("x"));
  return JSON.parse(JSON.stringify(jwe));
}

describe("parseJwe structure", () => {
  it.each([
    ["a missing iv", (j: Record<string, unknown>) => ({ ...j, iv: undefined })],
    ["a non-string tag", (j: Record<string, unknown>) => ({ ...j, tag: 3 })],
    ["invalid base64url in the protected header", (j: Record<string, unknown>) => ({ ...j, protected: "!!!" })],
    ["a protected header that is not JSON", (j: Record<string, unknown>) => ({ ...j, protected: b64("not json") })],
    ["a protected header that is not UTF-8", (j: Record<string, unknown>) => ({ ...j, protected: base64UrlEncode(new Uint8Array([0xff, 0xfe])) })],
    ["a protected header that is an array", (j: Record<string, unknown>) => ({ ...j, protected: b64("[]") })],
    ["a protected header that is null", (j: Record<string, unknown>) => ({ ...j, protected: b64("null") })],
    ["a recipient that is not an object", (j: Record<string, unknown>) => ({ ...j, recipients: [1] })],
    ["a recipient without header", (j: Record<string, unknown>) => ({ ...j, recipients: [{ encrypted_key: "AA" }] })],
    ["an extra recipient member", (j: Record<string, unknown>) => ({
      ...j,
      recipients: [{ ...(j.recipients as object[])[0], extra: 1 }],
    })],
    ["more than 16 recipients", (j: Record<string, unknown>) => ({
      ...j,
      recipients: new Array(17).fill((j.recipients as object[])[0]),
    })],
    ["a wrongly sized wrapped key", (j: Record<string, unknown>) => ({
      ...j,
      recipients: [{ ...(j.recipients as object[])[0], encrypted_key: base64UrlEncode(new Uint8Array(24)) }],
    })],
    ["a short tag", (j: Record<string, unknown>) => ({ ...j, tag: base64UrlEncode(new Uint8Array(8)) })],
    ["an oversized ciphertext", (j: Record<string, unknown>) => ({
      ...j,
      ciphertext: base64UrlEncode(new Uint8Array(MAX_CIPHERTEXT_BYTES + 1)),
    })],
    ["enc inside a recipient header", (j: Record<string, unknown>) => ({
      ...j,
      recipients: [{ ...(j.recipients as { header: object }[])[0], header: { ...(j.recipients as { header: object }[])[0].header, enc: "A256GCM" } }],
    })],
  ])("rejects %s", async (_name, mutate) => {
    const mutated = mutate(await validJwe());
    expect(() => parseJwe(mutated)).toThrow(JweError);
  });

  it("accepts a header member named like an Object prototype property", async () => {
    // "toString" is not in the protected header itself: no false disjointness hit.
    const jwe = await validJwe();
    const recipient = (jwe.recipients as { header: object }[])[0];
    Object.assign(recipient.header, { toString: "x" });
    expect(() => parseJwe(jwe)).not.toThrow();
  });
});

describe("content encryption helpers", () => {
  it("refuses a CEK that is not 256 bits", async () => {
    await expect(importCek(new Uint8Array(16))).rejects.toThrow(JweError);
  });

  it("refuses another content encryption algorithm", async () => {
    const cek = await importCek(randomBytes(32));
    await expect(encryptContent(cek, { enc: "A128GCM" }, [], utf8Encode("x"))).rejects.toThrow(JweError);
  });
});

describe("key management helpers", () => {
  const otherAlg: JweRecipient = { header: { alg: "RSA-OAEP" }, encrypted_key: "AA" };

  it("refuse a recipient of another algorithm", async () => {
    await expect(a256kwUnwrap(otherAlg, await gcmKey())).rejects.toThrow(JweError);
    await expect(a256gcmkwUnwrap(otherAlg, await gcmKey())).rejects.toThrow(JweError);
    await expect(pbes2Unwrap(otherAlg, utf8Encode("pw"))).rejects.toThrow(JweError);
  });

  it("A256GCMKW refuses wrongly sized native output", () => {
    const ok = { iv: new Uint8Array(12), tag: new Uint8Array(16), encryptedKey: new Uint8Array(32) };
    expect(() => a256gcmkwRecipient({ ...ok, iv: new Uint8Array(16) })).toThrow(JweError);
    expect(() => a256gcmkwRecipient({ ...ok, tag: new Uint8Array(8) })).toThrow(JweError);
    expect(() => a256gcmkwRecipient({ ...ok, encryptedKey: new Uint8Array(16) })).toThrow(JweError);
  });

  it("A256GCMKW refuses a header with wrongly sized parameters", async () => {
    const recipient = await a256gcmkwWrapper(await gcmKey())(randomBytes(32));
    expect(() => readA256gcmkw({ ...recipient, header: { ...recipient.header, iv: base64UrlEncode(new Uint8Array(8)) } })).toThrow(JweError);
    expect(() => readA256gcmkw({ ...recipient, header: { ...recipient.header, tag: base64UrlEncode(new Uint8Array(4)) } })).toThrow(JweError);
    expect(() => readA256gcmkw({ ...recipient, encrypted_key: base64UrlEncode(new Uint8Array(16)) })).toThrow(JweError);
  });

  it("A256GCMKW fails with the wrong key", async () => {
    const recipient = await a256gcmkwWrapper(await gcmKey())(randomBytes(32));
    await expect(a256gcmkwUnwrap(recipient, await gcmKey())).rejects.toThrow(JweError);
  });

  it("PBES2 refuses out of range counts when wrapping", () => {
    expect(() => pbes2Wrapper(utf8Encode("pw"), 999)).toThrow(JweError);
    expect(() => pbes2Wrapper(utf8Encode("pw"), 10001)).toThrow(JweError);
    expect(() => pbes2Wrapper(utf8Encode("pw"), 1500.5)).toThrow(JweError);
  });

  it("PBES2 refuses salts outside 8 to 64 bytes", async () => {
    const recipient = await pbes2Wrapper(utf8Encode("pw"), 1000)(randomBytes(32));
    for (const size of [4, 65]) {
      const header = { ...recipient.header, p2s: base64UrlEncode(new Uint8Array(size)) };
      await expect(pbes2Unwrap({ ...recipient, header }, utf8Encode("pw"))).rejects.toThrow(JweError);
    }
  });
});
