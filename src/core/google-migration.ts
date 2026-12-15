// Google Authenticator "Transfer accounts" QR codes:
// otpauth-migration://offline?data=<base64 protobuf MigrationPayload>
//
// message MigrationPayload {
//   repeated OtpParameters otp_parameters = 1;
//   int32 version = 2; int32 batch_size = 3; int32 batch_index = 4; int32 batch_id = 5;
// }
// message OtpParameters {
//   bytes secret = 1; string name = 2; string issuer = 3;
//   Algorithm algorithm = 4;  // 1 SHA1, 2 SHA256, 3 SHA512, 4 MD5
//   DigitCount digits = 5;    // 1 SIX, 2 EIGHT
//   OtpType type = 6;         // 1 HOTP, 2 TOTP
//   int64 counter = 7;
// }
// Google Authenticator always uses a 30 second period.

import { base64Decode, base64Encode, EncodingError, utf8Decode, utf8Encode } from "./encoding";
import { rethrowUnless } from "./errors";
import {
  OtpParamsError,
  validateOtpParams,
  type OtpAlgorithm,
  type OtpParams,
} from "./otp";
import { ProtobufError, ProtobufReader, ProtobufWriter } from "./protobuf";

export class MigrationUriError extends Error {}

export const MAX_MIGRATION_URI_LENGTH = 8192;
/** Accounts per QR code on export, keeps each code easy to scan. */
export const MIGRATION_BATCH_SIZE = 8;

export interface MigrationBatch {
  entries: OtpParams[];
  /** Accounts in the payload that could not be used (MD5, bad label...). */
  invalid: number;
  batchSize: number;
  batchIndex: number;
  batchId: number;
}

const ALGORITHMS: Record<number, OtpAlgorithm> = { 0: "SHA1", 1: "SHA1", 2: "SHA256", 3: "SHA512" };
const ALGORITHM_CODES: Record<OtpAlgorithm, number> = { SHA1: 1, SHA256: 2, SHA512: 3 };
const DIGITS: Record<number, number> = { 0: 6, 1: 6, 2: 8 };

function decodeText(bytes: Uint8Array): string {
  try {
    return utf8Decode(bytes);
  } catch {
    throw new MigrationUriError("Invalid UTF-8 text");
  }
}

function decodeOtpParameters(bytes: Uint8Array): OtpParams {
  const reader = new ProtobufReader(bytes);
  let secret: Uint8Array | undefined;
  let name = "";
  let issuer = "";
  let algorithmCode = 0;
  let digitsCode = 0;
  let typeCode = 0;
  let counter = 0;
  while (!reader.done) {
    const field = reader.readField();
    switch (field.number) {
      case 1: if (field.bytes) secret = field.bytes; break;
      case 2: if (field.bytes) name = decodeText(field.bytes); break;
      case 3: if (field.bytes) issuer = decodeText(field.bytes); break;
      case 4: algorithmCode = field.varint ?? 0; break;
      case 5: digitsCode = field.varint ?? 0; break;
      case 6: typeCode = field.varint ?? 0; break;
      case 7: counter = field.varint ?? 0; break;
    }
  }
  if (!secret) throw new MigrationUriError("Missing secret");
  const algorithm = ALGORITHMS[algorithmCode];
  if (!algorithm) throw new MigrationUriError("Unsupported algorithm");
  const digits = DIGITS[digitsCode];
  if (!digits) throw new MigrationUriError("Unsupported digits");
  // proto3 omits zero values: an unspecified type is read as TOTP, the
  // common case, as other migration decoders do.
  if (typeCode === 0) typeCode = 2;
  if (typeCode !== 1 && typeCode !== 2) {
    throw new MigrationUriError("Unsupported OTP type");
  }

  // The name may carry an "Issuer:" prefix, as an otpauth label would.
  let account = name.trim();
  const colon = account.indexOf(":");
  if (colon >= 0) {
    const prefix = account.slice(0, colon).trim();
    account = account.slice(colon + 1).trim();
    if (!issuer) issuer = prefix;
  }
  issuer = issuer.trim();
  if (issuer.includes(":") || account.includes(":")) {
    throw new MigrationUriError("Colon in label component");
  }

  const params: OtpParams = {
    type: typeCode === 1 ? "hotp" : "totp",
    issuer,
    account,
    secret: new Uint8Array(secret),
    algorithm,
    digits,
    period: 30,
    counter: typeCode === 1 ? counter : 0,
  };
  try {
    validateOtpParams(params);
  } catch (error) {
    rethrowUnless(error, OtpParamsError);
    throw new MigrationUriError((error as Error).message);
  }
  return params;
}

export function isMigrationUri(text: string): boolean {
  return text.slice(0, 20).toLowerCase().startsWith("otpauth-migration://");
}

export function parseMigrationUri(uri: string): MigrationBatch {
  if (uri.length > MAX_MIGRATION_URI_LENGTH) {
    throw new MigrationUriError("URI too long");
  }
  const match = /^otpauth-migration:\/\/offline\?(.*)$/i.exec(uri);
  if (!match) throw new MigrationUriError("Not a migration URI");
  let data: string | undefined;
  for (const pair of match[1].split("&")) {
    const eq = pair.indexOf("=");
    if (eq < 0 || pair.slice(0, eq) !== "data") continue;
    if (data !== undefined) throw new MigrationUriError("Duplicate data parameter");
    try {
      // A "+" turned into a space by form decoding along the way.
      data = decodeURIComponent(pair.slice(eq + 1)).replace(/ /g, "+");
    } catch {
      throw new MigrationUriError("Invalid percent-encoding");
    }
  }
  if (!data) throw new MigrationUriError("Missing data");

  try {
    const reader = new ProtobufReader(base64Decode(data));
    const batch: MigrationBatch = { entries: [], invalid: 0, batchSize: 1, batchIndex: 0, batchId: 0 };
    while (!reader.done) {
      const field = reader.readField();
      switch (field.number) {
        case 1:
          if (!field.bytes) break;
          // One account this app cannot use must not block the others.
          try {
            batch.entries.push(decodeOtpParameters(field.bytes));
          } catch (error) {
            rethrowUnless(error, MigrationUriError, ProtobufError);
            batch.invalid++;
          }
          break;
        case 3: batch.batchSize = field.varint ?? 1; break;
        case 4: batch.batchIndex = field.varint ?? 0; break;
        case 5: batch.batchId = field.varint ?? 0; break;
      }
    }
    // proto3 omits zero values: a zero size means a single QR code.
    batch.batchSize = Math.max(batch.batchSize, 1);
    if (batch.batchIndex >= batch.batchSize) throw new MigrationUriError("Invalid batch index");
    return batch;
  } catch (error) {
    rethrowUnless(error, ProtobufError, EncodingError);
    throw new MigrationUriError((error as Error).message);
  }
}

/** Builds one migration URI per batch of MIGRATION_BATCH_SIZE accounts. */
export function buildMigrationUris(entries: OtpParams[], batchId: number): string[] {
  const batches: OtpParams[][] = [];
  for (let i = 0; i < entries.length; i += MIGRATION_BATCH_SIZE) {
    batches.push(entries.slice(i, i + MIGRATION_BATCH_SIZE));
  }
  return batches.map((batch, index) => {
    const payload = new ProtobufWriter();
    for (const entry of batch) {
      validateOtpParams(entry);
      if (entry.type === "totp" && entry.period !== 30) {
        throw new MigrationUriError("Google Authenticator only supports 30 s periods");
      }
      if (entry.digits !== 6 && entry.digits !== 8) {
        throw new MigrationUriError("Google Authenticator only supports 6 or 8 digits");
      }
      const otp = new ProtobufWriter()
        .writeBytes(1, entry.secret)
        .writeBytes(2, utf8Encode(entry.account))
        .writeBytes(3, utf8Encode(entry.issuer))
        .writeVarint(4, ALGORITHM_CODES[entry.algorithm])
        .writeVarint(5, entry.digits === 8 ? 2 : 1)
        .writeVarint(6, entry.type === "hotp" ? 1 : 2);
      if (entry.type === "hotp") otp.writeVarint(7, entry.counter);
      payload.writeBytes(1, otp.finish());
    }
    payload
      .writeVarint(2, 1)
      .writeVarint(3, batches.length)
      .writeVarint(4, index)
      .writeVarint(5, batchId);
    return `otpauth-migration://offline?data=${encodeURIComponent(base64Encode(payload.finish()))}`;
  });
}

/** True when every entry can be represented in a migration payload. */
export function isMigrationCompatible(entry: OtpParams): boolean {
  return (entry.type === "hotp" || entry.period === 30) && (entry.digits === 6 || entry.digits === 8);
}
