// Non-secret preferences, kept in localStorage.

export interface Settings {
  /** Seconds in the background before the vault locks, 0 locks immediately. */
  lockAfterSeconds: number;
  /**
   * Ids of the accounts in the last encrypted backup, null if none was made.
   * Ids, not a count: deleting one account and adding another must still
   * bring the reminder back.
   */
  backedUpIds: string[] | null;
}

export const LOCK_DELAYS = [0, 30, 60, 300] as const;
export const CLIPBOARD_CLEAR_SECONDS = 30;

const KEY = "settings";
const DEFAULTS: Settings = { lockAfterSeconds: 30, backedUpIds: null };

export function loadSettings(): Settings {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>;
    return {
      lockAfterSeconds: LOCK_DELAYS.includes(stored.lockAfterSeconds as (typeof LOCK_DELAYS)[number])
        ? (stored.lockAfterSeconds as number)
        : DEFAULTS.lockAfterSeconds,
      backedUpIds:
        Array.isArray(stored.backedUpIds) && stored.backedUpIds.every((id) => typeof id === "string")
          ? stored.backedUpIds
          : DEFAULTS.backedUpIds,
    };
  } catch {
    return DEFAULTS;
  }
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Storage can be unavailable (private browsing): settings are not persisted.
  }
}

export function clearSettings(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}
