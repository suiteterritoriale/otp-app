import * as jose from "jose";
import { describe, expect, it } from "vitest";
import { base64UrlEncode, randomBytes, utf8Decode, utf8Encode } from "./encoding";
import {
  a256gcmkwUnwrap,
  a256gcmkwWrapper,
  a256kwUnwrap,
  a256kwWrapper,
  decryptContent,
  encryptContent,
  encryptJwe,
  JweError,
  parseJwe,
  pbes2Unwrap,
  pbes2Wrapper,
  type JweGeneral,
} from "./jwe";

const PLAINTEXT = utf8Encode('{"hello":"world"}');
// jose only accepts PBES2 when explicitly allowed.
const ALLOW_PBES2 = { keyManagementAlgorithms: ["PBES2-HS512+A256KW", "A256KW"] };
const HEADER = { enc: "A256GCM", typ: "test" };

async function aesKey(raw: Uint8Array, name: "AES-KW" | "AES-GCM"): Promise<CryptoKey> {
  const usages: KeyUsage[] = name === "AES-KW" ? ["wrapKey", "unwrapKey"] : ["encrypt", "decrypt"];
  return crypto.subtle.importKey("raw", new Uint8Array(raw), name, false, usages);
}

describe("JWE interoperability with panva/jose", () => {
  it("A256KW: jose decrypts ours", async () => {
    const raw = randomBytes(32);
    const { jwe } = await encryptJwe(HEADER, [a256kwWrapper(await aesKey(raw, "AES-KW"), { kid: "k" })], PLAINTEXT);
    const result = await jose.generalDecrypt(jwe, raw);
    expect(result.plaintext).toEqual(PLAINTEXT);
    expect(result.protectedHeader).toEqual(HEADER);
  });

  it("A256KW: we decrypt jose's", async () => {
    const raw = randomBytes(32);
    const jwe = await new jose.GeneralEncrypt(PLAINTEXT)
      .setProtectedHeader({ enc: "A256GCM" })
      .addRecipient(raw)
      .setUnprotectedHeader({ alg: "A256KW" })
      .encrypt();
    const { jwe: parsed, recipients } = parseJwe(jwe);
    const cek = await a256kwUnwrap(recipients[0], await aesKey(raw, "AES-KW"));
    expect(await decryptContent(parsed, cek)).toEqual(PLAINTEXT);
  });

  it("A256GCMKW: both directions", async () => {
    const raw = randomBytes(32);
    const { jwe } = await encryptJwe(HEADER, [a256gcmkwWrapper(await aesKey(raw, "AES-GCM"))], PLAINTEXT);
    expect((await jose.generalDecrypt(jwe, raw)).plaintext).toEqual(PLAINTEXT);

    const theirs = await new jose.GeneralEncrypt(PLAINTEXT)
      .setProtectedHeader({ enc: "A256GCM" })
      .addRecipient(raw)
      .setUnprotectedHeader({ alg: "A256GCMKW" })
      .encrypt();
    // jose puts the key wrap iv and tag in the protected header.
    const { jwe: parsed, recipients } = parseJwe(theirs);
    const cek = await a256gcmkwUnwrap(recipients[0], await aesKey(raw, "AES-GCM"));
    expect(await decryptContent(parsed, cek)).toEqual(PLAINTEXT);
  });

  it("PBES2-HS512+A256KW: both directions", async () => {
    const password = utf8Encode("ABCDEFGHIJKLMNOPQRSTUVWXYZ23");
    const { jwe } = await encryptJwe(HEADER, [pbes2Wrapper(password)], PLAINTEXT);
    expect(jwe.recipients[0].header.p2c).toBe(10000);
    expect((await jose.generalDecrypt(jwe, password, ALLOW_PBES2)).plaintext).toEqual(PLAINTEXT);

    const theirs = await new jose.GeneralEncrypt(PLAINTEXT)
      .setProtectedHeader({ enc: "A256GCM" })
      .addRecipient(password)
      .setUnprotectedHeader({ alg: "PBES2-HS512+A256KW" })
      .setKeyManagementParameters({ p2c: 4096 })
      .encrypt();
    const { jwe: parsed, recipients } = parseJwe(theirs);
    const cek = await pbes2Unwrap(recipients[0], password);
    expect(await decryptContent(parsed, cek)).toEqual(PLAINTEXT);
  });

  it("several recipients share one CEK", async () => {
    const kwRaw = randomBytes(32);
    const password = utf8Encode("correct horse");
    const { jwe } = await encryptJwe(
      HEADER,
      [a256kwWrapper(await aesKey(kwRaw, "AES-KW")), pbes2Wrapper(password, 1000)],
      PLAINTEXT,
    );
    expect(jwe.recipients).toHaveLength(2);
    expect((await jose.generalDecrypt(jwe, kwRaw)).plaintext).toEqual(PLAINTEXT);
    expect((await jose.generalDecrypt(jwe, password, ALLOW_PBES2)).plaintext).toEqual(PLAINTEXT);
  });

  it("re-encrypting with encryptContent keeps the recipients valid", async () => {
    const raw = randomBytes(32);
    const { jwe, cek } = await encryptJwe(HEADER, [a256kwWrapper(await aesKey(raw, "AES-KW"))], PLAINTEXT);
    const updated = await encryptContent(cek, HEADER, jwe.recipients, utf8Encode("second"));
    expect(updated.iv).not.toBe(jwe.iv);
    expect(utf8Decode((await jose.generalDecrypt(updated, raw)).plaintext)).toBe("second");
  });

  it("the returned CEK is not extractable", async () => {
    const { cek } = await encryptJwe(HEADER, [pbes2Wrapper(utf8Encode("x"), 1000)], PLAINTEXT);
    expect(cek.extractable).toBe(false);
  });
});

describe("JWE integrity", () => {
  async function sample(): Promise<{ jwe: JweGeneral; cek: CryptoKey }> {
    return encryptJwe(HEADER, [pbes2Wrapper(utf8Encode("pw"), 1000)], PLAINTEXT);
  }

  function flip(b64: string): string {
    const first = b64[0] === "A" ? "B" : "A";
    return first + b64.slice(1);
  }

  it("detects a modified protected header", async () => {
    const { jwe, cek } = await sample();
    const forged = { ...jwe, protected: base64UrlEncode(utf8Encode(JSON.stringify({ enc: "A256GCM", typ: "other" }))) };
    await expect(decryptContent(forged, cek)).rejects.toThrow(JweError);
  });

  it.each(["ciphertext", "tag", "iv"] as const)("detects a modified %s", async (member) => {
    const { jwe, cek } = await sample();
    await expect(decryptContent({ ...jwe, [member]: flip(jwe[member]) }, cek)).rejects.toThrow(JweError);
  });

  it("rejects a wrong password", async () => {
    const { jwe } = await sample();
    await expect(pbes2Unwrap(jwe.recipients[0], utf8Encode("wrong"))).rejects.toThrow(JweError);
  });
});

describe("parseJwe", () => {
  async function valid(): Promise<Record<string, unknown>> {
    const { jwe } = await encryptJwe(HEADER, [pbes2Wrapper(utf8Encode("pw"), 1000)], PLAINTEXT);
    return JSON.parse(JSON.stringify(jwe));
  }
  const header = (h: object) => base64UrlEncode(utf8Encode(JSON.stringify(h)));

  it("accepts a valid JWE", async () => {
    const jwe = await valid();
    expect(() => parseJwe(jwe)).not.toThrow();
  });

  it.each([
    ["an extra member", (j: Record<string, unknown>) => ({ ...j, aad: "AA" })],
    ["a compact JWE", () => "a.b.c.d.e"],
    ["no recipients", (j: Record<string, unknown>) => ({ ...j, recipients: [] })],
    ["another enc", (j: Record<string, unknown>) => ({ ...j, protected: header({ enc: "A128GCM" }) })],
    ["zip", (j: Record<string, unknown>) => ({ ...j, protected: header({ enc: "A256GCM", zip: "DEF" }) })],
    ["crit", (j: Record<string, unknown>) => ({ ...j, protected: header({ enc: "A256GCM", crit: ["x"] }) })],
    ["dir", (j: Record<string, unknown>) => ({ ...j, recipients: [{ header: { alg: "dir" }, encrypted_key: "" }] })],
    ["RSA", (j: Record<string, unknown>) => ({ ...j, recipients: [{ header: { alg: "RSA-OAEP-256" }, encrypted_key: "AA" }] })],
    ["a duplicated header parameter", (j: Record<string, unknown>) => ({
      ...j,
      recipients: [{ ...(j.recipients as { header: object }[])[0], header: { ...(j.recipients as { header: object }[])[0].header, typ: "x" } }],
    })],
    ["a short iv", (j: Record<string, unknown>) => ({ ...j, iv: "AAAA" })],
    ["padded base64", (j: Record<string, unknown>) => ({ ...j, tag: `${j.tag}==` })],
  ])("rejects %s", async (_name, mutate) => {
    const mutated = mutate(await valid());
    expect(() => parseJwe(mutated)).toThrow(JweError);
  });

  it("rejects out-of-range PBES2 counts before deriving", async () => {
    const jwe = await valid();
    const recipient = (jwe.recipients as { header: Record<string, unknown>; encrypted_key: string }[])[0];
    for (const p2c of [999, 10001, 1e9, "10000"]) {
      await expect(pbes2Unwrap({ ...recipient, header: { ...recipient.header, p2c } }, utf8Encode("pw")))
        .rejects.toThrow(JweError);
    }
  });
});
