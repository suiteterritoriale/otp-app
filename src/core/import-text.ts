// Extracts accounts from free text: a pasted URI, a scanned QR code or a
// plain text export with one URI per line.

import { rethrowUnless } from "./errors";
import { isMigrationUri, MigrationUriError, parseMigrationUri, type MigrationBatch } from "./google-migration";
import type { OtpParams } from "./otp";
import { OtpAuthUriError, parseOtpAuthUri } from "./otpauth";

export const MAX_IMPORT_TEXT_BYTES = 1024 * 1024;

export interface TextImport {
  entries: OtpParams[];
  /** Google Authenticator batches, to track multi-QR transfers. */
  batches: MigrationBatch[];
  /** Lines that looked like accounts but could not be parsed. */
  invalid: number;
}

export function parseImportText(text: string): TextImport {
  if (text.length > MAX_IMPORT_TEXT_BYTES) {
    return { entries: [], batches: [], invalid: 1 };
  }
  const result: TextImport = { entries: [], batches: [], invalid: 0 };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    try {
      if (isMigrationUri(line)) {
        const batch = parseMigrationUri(line);
        result.batches.push(batch);
        result.entries.push(...batch.entries);
        result.invalid += batch.invalid;
      } else if (line.toLowerCase().startsWith("otpauth://")) {
        result.entries.push(parseOtpAuthUri(line));
      }
    } catch (error) {
      rethrowUnless(error, OtpAuthUriError, MigrationUriError);
      result.invalid++;
    }
  }
  return result;
}
