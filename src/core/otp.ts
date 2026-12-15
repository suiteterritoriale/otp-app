// HOTP (RFC 4226) and TOTP (RFC 6238) on top of WebCrypto HMAC.

import { toBufferSource, utf8Encode } from "./encoding";

export type OtpAlgorithm = "SHA1" | "SHA256" | "SHA512";
export type OtpType = "totp" | "hotp";

export const OTP_ALGORITHMS: readonly OtpAlgorithm[] = ["SHA1", "SHA256", "SHA512"];
export const MIN_DIGITS = 6;
export const MAX_DIGITS = 8;
export const MIN_PERIOD = 1;
export const MAX_PERIOD = 86400;
/**
 * RFC 4226 asks services for 128-bit secrets, but some issue much shorter
 * ones. Refusing them would only lock the user out of the service, so any
 * non-empty secret is accepted.
 */
export const MIN_SECRET_BYTES = 1;
export const MAX_SECRET_BYTES = 128;
export const MAX_LABEL_BYTES = 256;

/** Steam Guard codes: 5 characters, SHA-1, 30 seconds. */
export const STEAM_DIGITS = 5;
export const STEAM_PERIOD = 30;
const STEAM_ALPHABET = "23456789BCDFGHJKMNPQRTVWXY";

/**
 * Control characters, bidirectional overrides (which can display "GitHub" for
 * another name) and lone surrogates (which cannot be percent-encoded).
 */
const FORBIDDEN_LABEL_CHARACTERS = /[\p{Cc}\u{61C}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]|\p{Cs}/u;

/** Account parameters, as carried by an otpauth URI. */
export interface OtpParams {
  type: OtpType;
  issuer: string;
  account: string;
  secret: Uint8Array;
  algorithm: OtpAlgorithm;
  digits: number;
  /** TOTP only, seconds. */
  period: number;
  /** HOTP only. */
  counter: number;
  /**
   * Steam Guard: a TOTP whose code is 5 characters from Steam's alphabet
   * (`digits` is STEAM_DIGITS). Absent for standard accounts.
   */
  steam?: boolean;
}

export class OtpParamsError extends Error {}

const HASHES: Record<OtpAlgorithm, string> = {
  SHA1: "SHA-1",
  SHA256: "SHA-256",
  SHA512: "SHA-512",
};

export function validateOtpParams(params: OtpParams): void {
  const { type, secret, algorithm, digits, period, counter } = params;
  if (type !== "totp" && type !== "hotp") {
    throw new OtpParamsError("Unsupported OTP type");
  }
  if (!OTP_ALGORITHMS.includes(algorithm)) {
    throw new OtpParamsError("Unsupported algorithm");
  }
  if (secret.length < MIN_SECRET_BYTES || secret.length > MAX_SECRET_BYTES) {
    throw new OtpParamsError("Secret length out of range");
  }
  if (params.steam) {
    if (type !== "totp" || algorithm !== "SHA1" || digits !== STEAM_DIGITS || period !== STEAM_PERIOD) {
      throw new OtpParamsError("Steam Guard is a 30 second SHA-1 TOTP with 5 characters");
    }
  } else if (!Number.isInteger(digits) || digits < MIN_DIGITS || digits > MAX_DIGITS) {
    throw new OtpParamsError("Digits out of range");
  }
  if (!Number.isInteger(period) || period < MIN_PERIOD || period > MAX_PERIOD) {
    throw new OtpParamsError("Period out of range");
  }
  // counter + 1 is stored after each HOTP code: it must stay representable.
  if (!Number.isSafeInteger(counter + 1) || counter < 0) {
    throw new OtpParamsError("Counter out of range");
  }
  for (const label of [params.issuer, params.account]) {
    // In UTF-8 bytes: percent-encoded in a URI, a byte takes up to 3
    // characters, and a stored URI must stay under MAX_URI_LENGTH.
    if (utf8Encode(label).length > MAX_LABEL_BYTES) {
      throw new OtpParamsError("Label too long");
    }
    if (FORBIDDEN_LABEL_CHARACTERS.test(label)) {
      throw new OtpParamsError("Forbidden character in label");
    }
  }
}

/**
 * Imports the secret as a non-extractable HMAC key: once imported, the raw
 * secret cannot be read back from the key object by JavaScript.
 */
export function importOtpKey(
  secret: Uint8Array,
  algorithm: OtpAlgorithm,
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    toBufferSource(secret),
    { name: "HMAC", hash: HASHES[algorithm] },
    false,
    ["sign"],
  );
}

/**
 * HOTP code. With `steam`, the truncated value is written as Steam Guard
 * characters instead of digits (`digits` is then STEAM_DIGITS).
 */
export async function hotp(
  key: CryptoKey,
  counter: number,
  digits: number,
  steam = false,
): Promise<string> {
  if (!Number.isSafeInteger(counter) || counter < 0) {
    throw new OtpParamsError("Counter out of range");
  }
  const message = new Uint8Array(8);
  const view = new DataView(message.buffer);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  // Dynamic truncation, RFC 4226 section 5.3.
  const offset = mac[mac.length - 1] & 0x0f;
  const binary =
    ((mac[offset] & 0x7f) << 24) |
    (mac[offset + 1] << 16) |
    (mac[offset + 2] << 8) |
    mac[offset + 3];
  if (steam) {
    // Least significant character first, as the Steam mobile app does.
    let code = "";
    let rest = binary;
    for (let i = 0; i < STEAM_DIGITS; i++) {
      code += STEAM_ALPHABET[rest % STEAM_ALPHABET.length];
      rest = Math.floor(rest / STEAM_ALPHABET.length);
    }
    return code;
  }
  return (binary % 10 ** digits).toString().padStart(digits, "0");
}

/** RFC 6238 time step counter, with T0 = 0. */
export function totpCounter(unixSeconds: number, period: number): number {
  return Math.floor(unixSeconds / period);
}

/** Seconds left before the code for `unixSeconds` expires. */
export function totpRemaining(unixSeconds: number, period: number): number {
  return period - (Math.floor(unixSeconds) % period);
}

export function totp(
  key: CryptoKey,
  unixSeconds: number,
  period: number,
  digits: number,
  steam = false,
): Promise<string> {
  return hotp(key, totpCounter(unixSeconds, period), digits, steam);
}
