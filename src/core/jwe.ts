// JSON Web Encryption (RFC 7516), General JSON Serialization, restricted to
// the profile documented in docs/vault-format.md:
//   enc: A256GCM only
//   alg: A256KW, A256GCMKW, PBES2-HS512+A256KW
// Everything runs on WebCrypto. The content encryption key (CEK) is only
// handled as raw bytes while it is being wrapped; for content encryption it
// lives in a non-extractable CryptoKey.

import {
  base64UrlDecode,
  base64UrlEncode,
  concatBytes,
  EncodingError,
  randomBytes,
  toBufferSource,
  utf8Decode,
  utf8Encode,
} from "./encoding";
import { rethrowUnless } from "./errors";

export class JweError extends Error {}

export const PBES2_ALG = "PBES2-HS512+A256KW";
export type JweAlg = "A256KW" | "A256GCMKW" | typeof PBES2_ALG;
export type JweHeader = Record<string, unknown>;

export interface JweRecipient {
  header: JweHeader;
  encrypted_key: string;
}

export interface JweGeneral {
  protected: string;
  recipients: JweRecipient[];
  iv: string;
  ciphertext: string;
  tag: string;
}

/** Wraps the raw CEK for one recipient. */
export type RecipientWrapper = (cek: Uint8Array) => Promise<JweRecipient>;

export const CEK_BYTES = 32;
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;
/** Largest accepted ciphertext, a vault of a few thousand accounts fits easily. */
export const MAX_CIPHERTEXT_BYTES = 4 * 1024 * 1024;
/**
 * PBES2 iteration bounds. The upper bound matches common JOSE libraries
 * (panva/jose 10 000, jwcrypto 16 384) and caps the cost of a hostile file.
 */
export const PBES2_MIN_COUNT = 1000;
export const PBES2_MAX_COUNT = 10000;
const PBES2_SALT_BYTES = 16;

const KNOWN_ALGS: readonly string[] = ["A256KW", "A256GCMKW", PBES2_ALG];

function decode(value: unknown, what: string): Uint8Array {
  if (typeof value !== "string") throw new JweError(`Missing ${what}`);
  try {
    return base64UrlDecode(value);
  } catch (error) {
    rethrowUnless(error, EncodingError);
    throw new JweError(`Invalid ${what}`);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface ParsedJwe {
  jwe: JweGeneral;
  protectedHeader: JweHeader;
  /**
   * Recipients with their joint header (protected + per-recipient, RFC 7516
   * section 7.2.1): some producers put key wrap parameters such as the
   * A256GCMKW iv and tag in the protected header.
   */
  recipients: JweRecipient[];
}

/** Validates structure and returns the decoded headers. */
export function parseJwe(input: unknown): ParsedJwe {
  if (!isPlainObject(input)) throw new JweError("Not a JWE object");
  const allowed = new Set(["protected", "recipients", "iv", "ciphertext", "tag"]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw new JweError(`Unsupported JWE member: ${key}`);
  }
  const { recipients } = input;
  if (!Array.isArray(recipients) || recipients.length === 0 || recipients.length > 16) {
    throw new JweError("Invalid recipients");
  }
  let protectedHeader: unknown;
  try {
    protectedHeader = JSON.parse(utf8Decode(decode(input.protected, "protected header")));
  } catch (error) {
    if (error instanceof JweError) throw error;
    throw new JweError("Invalid protected header");
  }
  if (!isPlainObject(protectedHeader)) throw new JweError("Invalid protected header");
  if (protectedHeader.enc !== "A256GCM") throw new JweError("Unsupported enc");
  if (Object.hasOwn(protectedHeader, "zip") || Object.hasOwn(protectedHeader, "crit")) {
    throw new JweError("Unsupported header parameter");
  }
  for (const recipient of recipients) {
    if (!isPlainObject(recipient) || !isPlainObject(recipient.header)) {
      throw new JweError("Invalid recipient");
    }
    for (const key of Object.keys(recipient)) {
      if (key !== "header" && key !== "encrypted_key") {
        throw new JweError(`Unsupported recipient member: ${key}`);
      }
    }
    for (const key of Object.keys(recipient.header)) {
      // RFC 7516 section 7.2.1: header parameter names must be disjoint.
      if (Object.hasOwn(protectedHeader, key) || key === "zip" || key === "crit" || key === "enc") {
        throw new JweError(`Invalid recipient header parameter: ${key}`);
      }
    }
  }
  const joint = (recipients as JweRecipient[]).map((recipient) => ({
    header: { ...protectedHeader, ...recipient.header },
    encrypted_key: recipient.encrypted_key,
  }));
  for (const { header, encrypted_key } of joint) {
    if (!KNOWN_ALGS.includes(header.alg as string)) {
      throw new JweError("Unsupported alg");
    }
    const keyLength = decode(encrypted_key, "encrypted key").length;
    if (keyLength !== (header.alg === "A256GCMKW" ? CEK_BYTES : CEK_BYTES + 8)) {
      throw new JweError("Invalid encrypted key length");
    }
  }
  if (decode(input.iv, "iv").length !== GCM_IV_BYTES) throw new JweError("Invalid iv");
  if (decode(input.tag, "tag").length !== GCM_TAG_BYTES) throw new JweError("Invalid tag");
  if (decode(input.ciphertext, "ciphertext").length > MAX_CIPHERTEXT_BYTES) {
    throw new JweError("Ciphertext too large");
  }
  return { jwe: input as unknown as JweGeneral, protectedHeader, recipients: joint };
}

export async function importCek(cek: Uint8Array): Promise<CryptoKey> {
  if (cek.length !== CEK_BYTES) throw new JweError("Invalid CEK length");
  return crypto.subtle.importKey("raw", toBufferSource(cek), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

/**
 * Encrypts `plaintext` under `cek` and returns a JWE carrying the given
 * recipients. Used both for new JWEs and to re-encrypt a vault in place,
 * where the recipients (wrapped CEK) stay the same and only iv changes.
 */
export async function encryptContent(
  cek: CryptoKey,
  protectedHeader: JweHeader,
  recipients: JweRecipient[],
  plaintext: Uint8Array,
): Promise<JweGeneral> {
  if (protectedHeader.enc !== "A256GCM") throw new JweError("Unsupported enc");
  const protectedB64 = base64UrlEncode(utf8Encode(JSON.stringify(protectedHeader)));
  const iv = randomBytes(GCM_IV_BYTES);
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: utf8Encode(protectedB64), tagLength: 128 },
      cek,
      toBufferSource(plaintext),
    ),
  );
  return {
    protected: protectedB64,
    recipients,
    iv: base64UrlEncode(iv),
    ciphertext: base64UrlEncode(sealed.subarray(0, sealed.length - GCM_TAG_BYTES)),
    tag: base64UrlEncode(sealed.subarray(sealed.length - GCM_TAG_BYTES)),
  };
}

/** Creates a JWE with a fresh random CEK wrapped for every recipient. */
export async function encryptJwe(
  protectedHeader: JweHeader,
  wrappers: RecipientWrapper[],
  plaintext: Uint8Array,
): Promise<{ jwe: JweGeneral; cek: CryptoKey }> {
  const rawCek = randomBytes(CEK_BYTES);
  try {
    const recipients: JweRecipient[] = [];
    for (const wrap of wrappers) recipients.push(await wrap(rawCek));
    const cek = await importCek(rawCek);
    return { jwe: await encryptContent(cek, protectedHeader, recipients, plaintext), cek };
  } finally {
    rawCek.fill(0);
  }
}

export async function decryptContent(jwe: JweGeneral, cek: CryptoKey): Promise<Uint8Array> {
  const sealed = concatBytes(decode(jwe.ciphertext, "ciphertext"), decode(jwe.tag, "tag"));
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: toBufferSource(decode(jwe.iv, "iv")),
          additionalData: utf8Encode(jwe.protected),
          tagLength: 128,
        },
        cek,
        sealed,
      ),
    );
  } catch {
    throw new JweError("Decryption failed");
  }
}

// ---- A256KW (RFC 7518 section 4.4) -----------------------------------------

async function aesKwWrap(kek: CryptoKey, cek: Uint8Array): Promise<Uint8Array> {
  // WebCrypto can only wrap a CryptoKey, so the CEK is briefly imported as an
  // extractable key for the wrap operation and dropped right after.
  const temp = await crypto.subtle.importKey("raw", toBufferSource(cek), "AES-GCM", true, [
    "encrypt",
  ]);
  return new Uint8Array(await crypto.subtle.wrapKey("raw", temp, kek, "AES-KW"));
}

async function aesKwUnwrap(kek: CryptoKey, encryptedKey: Uint8Array): Promise<CryptoKey> {
  try {
    return await crypto.subtle.unwrapKey(
      "raw",
      toBufferSource(encryptedKey),
      kek,
      "AES-KW",
      "AES-GCM",
      false,
      ["encrypt", "decrypt"],
    );
  } catch {
    throw new JweError("Key unwrap failed");
  }
}

/** `kek` must be an AES-KW key with wrapKey and/or unwrapKey usages. */
export function a256kwWrapper(kek: CryptoKey, header: JweHeader = {}): RecipientWrapper {
  return async (cek) => ({
    header: { ...header, alg: "A256KW" },
    encrypted_key: base64UrlEncode(await aesKwWrap(kek, cek)),
  });
}

export async function a256kwUnwrap(recipient: JweRecipient, kek: CryptoKey): Promise<CryptoKey> {
  if (recipient.header.alg !== "A256KW") throw new JweError("Unexpected alg");
  return aesKwUnwrap(kek, decode(recipient.encrypted_key, "encrypted key"));
}

// ---- A256GCMKW (RFC 7518 section 4.7) --------------------------------------
// On mobile the wrapping key lives in the platform keystore and the wrap is
// done natively; these helpers build and read the same header shape.

export interface GcmWrapped {
  iv: Uint8Array;
  tag: Uint8Array;
  encryptedKey: Uint8Array;
}

export function a256gcmkwRecipient(wrapped: GcmWrapped, header: JweHeader = {}): JweRecipient {
  if (wrapped.iv.length !== GCM_IV_BYTES || wrapped.tag.length !== GCM_TAG_BYTES ||
      wrapped.encryptedKey.length !== CEK_BYTES) {
    throw new JweError("Invalid A256GCMKW output");
  }
  return {
    header: {
      ...header,
      alg: "A256GCMKW",
      iv: base64UrlEncode(wrapped.iv),
      tag: base64UrlEncode(wrapped.tag),
    },
    encrypted_key: base64UrlEncode(wrapped.encryptedKey),
  };
}

export function readA256gcmkw(recipient: JweRecipient): GcmWrapped {
  if (recipient.header.alg !== "A256GCMKW") throw new JweError("Unexpected alg");
  const wrapped = {
    iv: decode(recipient.header.iv, "iv"),
    tag: decode(recipient.header.tag, "tag"),
    encryptedKey: decode(recipient.encrypted_key, "encrypted key"),
  };
  if (wrapped.iv.length !== GCM_IV_BYTES || wrapped.tag.length !== GCM_TAG_BYTES ||
      wrapped.encryptedKey.length !== CEK_BYTES) {
    throw new JweError("Invalid A256GCMKW header");
  }
  return wrapped;
}

/** WebCrypto implementation, used for tests and for non-native key stores. */
export function a256gcmkwWrapper(kek: CryptoKey, header: JweHeader = {}): RecipientWrapper {
  return async (cek) => {
    const iv = randomBytes(GCM_IV_BYTES);
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt({ name: "AES-GCM", iv, tagLength: 128 }, kek, toBufferSource(cek)),
    );
    return a256gcmkwRecipient(
      {
        iv,
        tag: sealed.subarray(CEK_BYTES),
        encryptedKey: sealed.subarray(0, CEK_BYTES),
      },
      header,
    );
  };
}

export async function a256gcmkwUnwrap(recipient: JweRecipient, kek: CryptoKey): Promise<CryptoKey> {
  const { iv, tag, encryptedKey } = readA256gcmkw(recipient);
  let raw: Uint8Array;
  try {
    raw = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: toBufferSource(iv), tagLength: 128 },
        kek,
        concatBytes(encryptedKey, tag),
      ),
    );
  } catch {
    throw new JweError("Key unwrap failed");
  }
  try {
    return await importCek(raw);
  } finally {
    raw.fill(0);
  }
}

// ---- PBES2-HS512+A256KW (RFC 7518 section 4.8) -----------------------------

async function pbes2Kek(
  password: Uint8Array,
  p2s: Uint8Array,
  p2c: number,
  usage: KeyUsage,
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", toBufferSource(password), "PBKDF2", false, [
    "deriveKey",
  ]);
  // Salt = UTF8(alg) || 0x00 || p2s
  const salt = concatBytes(utf8Encode(PBES2_ALG), new Uint8Array([0]), p2s);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-512", salt, iterations: p2c },
    base,
    { name: "AES-KW", length: 256 },
    false,
    [usage],
  );
}

export function pbes2Wrapper(password: Uint8Array, p2c: number = PBES2_MAX_COUNT): RecipientWrapper {
  if (!Number.isInteger(p2c) || p2c < PBES2_MIN_COUNT || p2c > PBES2_MAX_COUNT) {
    throw new JweError("Invalid PBES2 count");
  }
  return async (cek) => {
    const p2s = randomBytes(PBES2_SALT_BYTES);
    const kek = await pbes2Kek(password, p2s, p2c, "wrapKey");
    return {
      header: { alg: PBES2_ALG, p2s: base64UrlEncode(p2s), p2c },
      encrypted_key: base64UrlEncode(await aesKwWrap(kek, cek)),
    };
  };
}

export async function pbes2Unwrap(recipient: JweRecipient, password: Uint8Array): Promise<CryptoKey> {
  const { header } = recipient;
  if (header.alg !== PBES2_ALG) throw new JweError("Unexpected alg");
  const p2c = header.p2c;
  if (typeof p2c !== "number" || !Number.isInteger(p2c) ||
      p2c < PBES2_MIN_COUNT || p2c > PBES2_MAX_COUNT) {
    throw new JweError("Invalid PBES2 count");
  }
  const p2s = decode(header.p2s, "p2s");
  if (p2s.length < 8 || p2s.length > 64) throw new JweError("Invalid PBES2 salt");
  const kek = await pbes2Kek(password, p2s, p2c, "unwrapKey");
  return aesKwUnwrap(kek, decode(recipient.encrypted_key, "encrypted key"));
}
