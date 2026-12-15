// The API the preload script exposes to the web app as `window.lstDesktop`.
// Types only: shared by the main process, the preload and src/platform/desktop.ts.

/**
 * - device: key released by the OS after Touch ID, Windows Hello or the
 *   account password (macOS, Windows)
 * - browser: key kept by the OS keyring (or Electron's fallback), no user
 *   verification
 */
export type DesktopSlot = "device" | "browser";

export type DesktopErrorCode = "CANCELLED" | "NOT_SECURE" | "KEY_INVALIDATED" | "CONFLICT" | "FAILED";

/**
 * Errors lose their properties when crossing the context bridge, so failures
 * are returned as values.
 */
export type DesktopResult<T> = { ok: true; value: T } | { ok: false; code: DesktopErrorCode; message: string };

/** AES-256-GCM output, standard base64. */
export interface WrappedKey {
  iv: string;
  tag: string;
  encryptedKey: string;
}

export interface DesktopStatus {
  /** OS key store with user presence available (Touch ID, Windows Hello...). */
  device: boolean;
}

export interface DesktopBridge {
  readonly os: "darwin" | "win32" | "linux";
  status(): Promise<DesktopResult<DesktopStatus>>;
  /** Creates (or replaces) the key of `slot`. May prompt the user (Windows Hello). */
  createKey(slot: DesktopSlot): Promise<DesktopResult<null>>;
  deleteKey(slot: DesktopSlot): Promise<DesktopResult<null>>;
  /** Wraps a 32-byte key (base64). Prompts the user for the device slot. */
  wrapKey(slot: DesktopSlot, key: string, reason: string): Promise<DesktopResult<WrappedKey>>;
  /** Returns the unwrapped key (base64). Prompts the user for the device slot. */
  unwrapKey(slot: DesktopSlot, wrapped: WrappedKey, reason: string): Promise<DesktopResult<string>>;
  readVault(): Promise<DesktopResult<string | null>>;
  /** Fails with CONFLICT when the stored vault is no longer `previous`. */
  writeVault(data: string, previous: string | null): Promise<DesktopResult<null>>;
  deleteVault(): Promise<DesktopResult<null>>;
  copySensitive(text: string, clearAfterSeconds: number): Promise<DesktopResult<null>>;
  /** Resolves to false when the user cancelled the save dialog. */
  saveFile(filename: string, content: string): Promise<DesktopResult<boolean>>;
  /** Called when the session locks or the computer goes to sleep. */
  onLockRequest(listener: () => void): () => void;
}
