// Plaintext payloads carried inside vault and backup JWEs. Every account is
// stored as a standard otpauth URI so a decrypted file is usable by any
// authenticator app.

import { parseOtpAuthUri, serializeOtpAuthUri } from "./otpauth";
import type { OtpParams } from "./otp";

export class PayloadError extends Error {}

export const VAULT_TYP = "fr.gouv.anct.suite.totp.vault";
export const BACKUP_TYP = "fr.gouv.anct.suite.totp.backup";
export const PAYLOAD_VERSION = 1;
export const MAX_ENTRIES = 5000;

export interface Entry {
  id: string;
  params: OtpParams;
}

interface SerializedEntry {
  id?: string;
  uri: string;
}

interface Payload {
  format: string;
  version: number;
  entries: SerializedEntry[];
}

export function newEntryId(): string {
  return crypto.randomUUID();
}

export interface MergeResult {
  entries: Entry[];
  added: number;
  updated: number;
  unchanged: number;
}

function sameKey(a: OtpParams, b: OtpParams): boolean {
  return (
    a.issuer === b.issuer &&
    a.account === b.account &&
    a.secret.length === b.secret.length &&
    a.secret.every((byte, i) => byte === b.secret[i])
  );
}

/**
 * Adds accounts to a list. An account with the same service, name and secret
 * as an existing one is the same account: its settings (type, digits...) are
 * updated, e.g. after a wrong manual entry. An HOTP counter never goes back,
 * which would show codes already used.
 */
export function mergeEntries(existing: readonly Entry[], incoming: readonly OtpParams[]): MergeResult {
  const entries = [...existing];
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  for (const candidate of incoming) {
    const index = entries.findIndex((entry) => sameKey(entry.params, candidate));
    if (index < 0) {
      entries.push({ id: newEntryId(), params: candidate });
      added++;
      continue;
    }
    const current = entries[index].params;
    const counter =
      current.type === "hotp" && candidate.type === "hotp" ? Math.max(current.counter, candidate.counter) : candidate.counter;
    const next: OtpParams = { ...candidate, counter };
    if (
      next.type === current.type &&
      next.algorithm === current.algorithm &&
      next.digits === current.digits &&
      next.period === current.period &&
      next.counter === current.counter &&
      Boolean(next.steam) === Boolean(current.steam)
    ) {
      unchanged++;
    } else {
      entries[index] = { ...entries[index], params: next };
      updated++;
    }
  }
  return { entries, added, updated, unchanged };
}

export function serializePayload(format: string, entries: Entry[], withIds: boolean): string {
  // parsePayload refuses more: writing them would make the file unreadable.
  if (entries.length > MAX_ENTRIES) throw new PayloadError("Too many entries");
  const payload: Payload = {
    format,
    version: PAYLOAD_VERSION,
    entries: entries.map((entry) => {
      const uri = serializeOtpAuthUri(entry.params);
      // Never write what parsePayload would refuse to read back: the whole
      // vault would become unreadable.
      parseOtpAuthUri(uri);
      return withIds ? { id: entry.id, uri } : { uri };
    }),
  };
  return JSON.stringify(payload);
}

/**
 * Parses a payload. Unknown members are ignored so newer versions can add
 * fields, but the format and version must match exactly.
 */
export function parsePayload(format: string, json: string): Entry[] {
  let payload: unknown;
  try {
    payload = JSON.parse(json);
  } catch {
    throw new PayloadError("Invalid JSON");
  }
  if (typeof payload !== "object" || payload === null) throw new PayloadError("Invalid payload");
  const { format: actualFormat, version, entries } = payload as Record<string, unknown>;
  if (actualFormat !== format) throw new PayloadError("Unexpected payload format");
  if (version !== PAYLOAD_VERSION) throw new PayloadError("Unsupported payload version");
  if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) {
    throw new PayloadError("Invalid entries");
  }
  const seen = new Set<string>();
  return entries.map((raw: unknown) => {
    if (typeof raw !== "object" || raw === null) throw new PayloadError("Invalid entry");
    const { id, uri } = raw as Record<string, unknown>;
    if (typeof uri !== "string") throw new PayloadError("Invalid entry URI");
    let entryId: string;
    if (id === undefined) {
      entryId = newEntryId();
    } else if (typeof id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(id) && !seen.has(id)) {
      entryId = id;
    } else {
      throw new PayloadError("Invalid entry id");
    }
    seen.add(entryId);
    return { id: entryId, params: parseOtpAuthUri(uri) };
  });
}
