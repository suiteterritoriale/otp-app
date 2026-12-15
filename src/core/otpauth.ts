// otpauth:// URI parsing and serialization.
//
// Consumer rules follow draft-andesco-otpauth-uri-01, see
// docs/otpauth.md for the rules we apply and where we deviate.

import { base32Decode, base32Encode, Base32Error } from "./base32";
import { rethrowUnless } from "./errors";
import {
  MAX_DIGITS,
  MIN_DIGITS,
  OTP_ALGORITHMS,
  OtpParamsError,
  STEAM_DIGITS,
  STEAM_PERIOD,
  validateOtpParams,
  type OtpAlgorithm,
  type OtpParams,
  type OtpType,
} from "./otp";

export const MAX_URI_LENGTH = 4096;

export class OtpAuthUriError extends Error {}

const KNOWN_PARAMS = new Set([
  "secret",
  "issuer",
  "algorithm",
  "digits",
  "period",
  "counter",
  "encoder",
]);

function percentDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new OtpAuthUriError("Invalid percent-encoding");
  }
}

/**
 * For service and account names. UTF-8 is the standard, but sites still on
 * ISO-8859-1 send "é" as "%E9", which is not valid UTF-8: such a name is read
 * as ISO-8859-1 rather than refusing the account. A malformed escape ("%E",
 * "%ZZ") is still an error, and the result goes through the label character
 * checks (ISO-8859-1 control characters are refused there).
 */
function percentDecodeName(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    if (/%(?![0-9a-f]{2})/i.test(value)) throw new OtpAuthUriError("Invalid percent-encoding");
    return value.replace(/%([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  }
}

function parseDecimal(value: string, name: string): number {
  if (!/^[0-9]{1,20}$/.test(value)) {
    throw new OtpAuthUriError(`Invalid ${name}`);
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new OtpAuthUriError(`Unsupported ${name}`);
  }
  return number;
}

export function parseOtpAuthUri(uri: string): OtpParams {
  if (uri.length > MAX_URI_LENGTH) {
    throw new OtpAuthUriError("URI too long");
  }
  const prefix = "otpauth://";
  if (uri.slice(0, prefix.length).toLowerCase() !== prefix) {
    throw new OtpAuthUriError("Not an otpauth URI");
  }
  const rest = uri.slice(prefix.length);
  if (rest.includes("#")) {
    throw new OtpAuthUriError("Unexpected fragment");
  }

  const slash = rest.indexOf("/");
  if (slash < 0) throw new OtpAuthUriError("Missing label");
  const type = rest.slice(0, slash).toLowerCase();
  if (type !== "totp" && type !== "hotp") {
    throw new OtpAuthUriError("Unsupported OTP type");
  }

  const query = rest.indexOf("?", slash);
  const rawLabel = query < 0 ? rest.slice(slash + 1) : rest.slice(slash + 1, query);
  const rawQuery = query < 0 ? "" : rest.slice(query + 1);

  // Split at the first separator, literal ":" or "%3A".
  const separator = /:|%3a/i.exec(rawLabel);
  let labelIssuer = "";
  let account: string;
  if (separator) {
    labelIssuer = percentDecodeName(rawLabel.slice(0, separator.index)).trim();
    account = percentDecodeName(rawLabel.slice(separator.index + separator[0].length)).trim();
  } else {
    account = percentDecodeName(rawLabel).trim();
  }
  if (labelIssuer.includes(":") || account.includes(":")) {
    throw new OtpAuthUriError("Colon in label component");
  }

  const params = new Map<string, string>();
  for (const pair of rawQuery.split("&")) {
    if (pair === "") continue;
    const eq = pair.indexOf("=");
    const name = (eq < 0 ? pair : pair.slice(0, eq)).toLowerCase();
    if (!KNOWN_PARAMS.has(name)) continue;
    if (params.has(name)) {
      throw new OtpAuthUriError(`Duplicate parameter: ${name}`);
    }
    const value = eq < 0 ? "" : pair.slice(eq + 1);
    params.set(name, name === "issuer" ? percentDecodeName(value) : percentDecode(value));
  }

  const rawSecret = params.get("secret");
  if (!rawSecret) throw new OtpAuthUriError("Missing secret");
  let secret: Uint8Array;
  try {
    secret = base32Decode(rawSecret);
  } catch (error) {
    rethrowUnless(error, Base32Error);
    throw new OtpAuthUriError("Invalid secret");
  }

  // The issuer parameter is authoritative, the label prefix is the fallback.
  // "+" is a literal plus (RFC 3986), but some services form-encode the
  // issuer: "ACME+Co" next to a label "ACME%20Co" means "ACME Co".
  let issuer = (params.get("issuer") ?? "").trim() || labelIssuer;
  if (issuer.includes("+") && labelIssuer === issuer.replace(/\+/g, " ")) issuer = labelIssuer;
  // Key Uri Format: neither the issuer nor the account may contain a colon.
  // Such an issuer could not be written back to a label.
  if (issuer.includes(":")) {
    throw new OtpAuthUriError("Colon in issuer");
  }

  // Steam Guard: "encoder=steam" (pyotp, this app's exports) or, as FreeOTP
  // and Yubico Authenticator read it, the issuer "Steam". Its parameters are
  // fixed, whatever the URI says.
  const steam = issuer.toLowerCase() === "steam" || params.get("encoder")?.toLowerCase() === "steam";
  if (steam && type !== "totp") throw new OtpAuthUriError("Steam Guard accounts are time based");

  // Some services write "SHA-256" or leave the value empty.
  const algorithm = steam ? "SHA1" : (params.get("algorithm") || "SHA1").toUpperCase().replace(/^SHA[-_]/, "SHA");
  if (!OTP_ALGORITHMS.includes(algorithm as OtpAlgorithm)) {
    throw new OtpAuthUriError("Unsupported algorithm");
  }

  const digitsParam = params.get("digits");
  let digits = STEAM_DIGITS;
  if (!steam) {
    digits = digitsParam === undefined ? 6 : parseDecimal(digitsParam, "digits");
    if (digits < MIN_DIGITS || digits > MAX_DIGITS) {
      throw new OtpAuthUriError("Unsupported digits");
    }
  }

  let period = STEAM_PERIOD;
  let counter = 0;
  if (type === "hotp") {
    const counterParam = params.get("counter");
    if (counterParam === undefined) throw new OtpAuthUriError("Missing counter");
    counter = parseDecimal(counterParam, "counter");
  } else if (!steam) {
    const periodParam = params.get("period");
    if (periodParam !== undefined) {
      period = parseDecimal(periodParam, "period");
      if (period === 0) throw new OtpAuthUriError("Invalid period");
    }
  }

  const result: OtpParams = {
    type: type as OtpType,
    issuer,
    account,
    secret,
    algorithm: algorithm as OtpAlgorithm,
    digits,
    period,
    counter,
    ...(steam ? { steam: true } : {}),
  };
  try {
    validateOtpParams(result);
  } catch (error) {
    rethrowUnless(error, OtpParamsError);
    throw new OtpAuthUriError((error as Error).message);
  }
  return result;
}

export function serializeOtpAuthUri(params: OtpParams): string {
  validateOtpParams(params);
  if (params.issuer.includes(":") || params.account.includes(":")) {
    throw new OtpAuthUriError("Colon in label component");
  }
  const label = params.issuer
    ? `${encodeURIComponent(params.issuer)}:${encodeURIComponent(params.account)}`
    : encodeURIComponent(params.account);
  const query = [`secret=${base32Encode(params.secret)}`];
  if (params.issuer) query.push(`issuer=${encodeURIComponent(params.issuer)}`);
  query.push(`algorithm=${params.algorithm}`, `digits=${params.digits}`);
  if (params.type === "totp") {
    query.push(`period=${params.period}`);
  } else {
    query.push(`counter=${params.counter}`);
  }
  // Read by pyotp and this app; other apps may only recognize the issuer.
  if (params.steam) query.push("encoder=steam");
  return `otpauth://${params.type}/${label}?${query.join("&")}`;
}
