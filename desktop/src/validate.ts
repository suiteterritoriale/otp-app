// Checks of the values the renderer sends over IPC. The page is trusted code,
// but a bug or an injected script must not reach the main process with
// unexpected types or sizes.

import type { DesktopSlot, WrappedKey } from "./bridge.js";
import { DesktopFailure } from "./errors.js";

/** Vault files and backups are small; the import limit is 8 MiB. */
export const MAX_CONTENT_CHARS = 16 * 1024 * 1024;

function invalid(what: string): DesktopFailure {
  return new DesktopFailure(`Invalid ${what}`, "FAILED");
}

export function slot(value: unknown): DesktopSlot {
  if (value === "device" || value === "browser") return value;
  throw invalid("slot");
}

export function text(value: unknown, maxLength: number, what = "text"): string {
  if (typeof value === "string" && value.length <= maxLength) return value;
  throw invalid(what);
}

export function nullableText(value: unknown, maxLength: number): string | null {
  return value === null ? null : text(value, maxLength);
}

export function wrappedKey(value: unknown): WrappedKey {
  if (typeof value !== "object" || value === null) throw invalid("wrapped key");
  const { iv, tag, encryptedKey } = value as Record<string, unknown>;
  return {
    iv: text(iv, 64, "wrapped key"),
    tag: text(tag, 64, "wrapped key"),
    encryptedKey: text(encryptedKey, 64, "wrapped key"),
  };
}

export function seconds(value: unknown): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 600) return value;
  throw invalid("delay");
}

/** A plain file name suggested to the save dialog, without any directory. */
export function filename(value: unknown): string {
  const name = text(value, 255, "file name");
  // eslint-disable-next-line no-control-regex
  if (name === "" || name === "." || name === ".." || /[/\\:\u0000-\u001f]/.test(name)) {
    throw invalid("file name");
  }
  return name;
}
