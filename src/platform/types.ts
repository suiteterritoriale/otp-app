import type { JweRecipient, RecipientWrapper } from "../core/jwe";

/**
 * How the vault key is protected:
 * - device: platform key store, unlocked by biometrics or the device passcode
 *   (mobile, macOS, Windows)
 * - passkey: WebAuthn passkey with the PRF extension (web)
 * - browser: key kept without user verification: by the browser (web) or by
 *   the OS keyring (desktop)
 */
export type ProtectionKind = "device" | "passkey" | "browser";

export type PlatformName = "web" | "android" | "ios" | "macos" | "windows" | "linux";

export function isDesktop(name: PlatformName): boolean {
  return name === "macos" || name === "windows" || name === "linux";
}

export interface KeyStore {
  readonly kind: ProtectionKind;
  /** Creates a new wrapping key. May prompt the user. */
  createSlot(): Promise<RecipientWrapper>;
  /** Unwraps the CEK from the matching recipient. May prompt the user. */
  unwrap(recipients: JweRecipient[]): Promise<CryptoKey>;
  /** Forgets the wrapping key. */
  destroy(): Promise<void>;
}

export interface Platform {
  readonly name: PlatformName;
  /** Protection kinds usable on this device, strongest first. */
  availableProtections(): Promise<ProtectionKind[]>;
  keyStore(kind: ProtectionKind): KeyStore;
  readVault(): Promise<string | null>;
  /**
   * Replaces the stored vault. Throws VaultConflictError when the stored vault
   * is no longer `previous`, e.g. another browser tab changed it.
   */
  writeVault(serialized: string, previous: string | null): Promise<void>;
  deleteVault(): Promise<void>;
  /** Calls `listener` when another tab changed or deleted the vault (web). */
  onVaultChange(listener: () => void): () => void;
  /**
   * Copies a code, flagged as sensitive where the OS supports it, and clears it
   * later. A promise is accepted so the copy can start within the user gesture.
   */
  copySensitive(text: string | Promise<string>, clearAfterSeconds: number): Promise<void>;
  /**
   * Hands a file to the user (download on the web, save dialog on mobile).
   * Resolves to false when the user cancelled the save dialog.
   */
  saveFile(filename: string, content: string, mimeType: string): Promise<boolean>;
  /** Notifies screen recording or mirroring state changes (iOS). */
  onScreenCaptureChange(listener: (captured: boolean) => void): () => void;
  /** Calls `listener` when the session locks or the computer sleeps (desktop). */
  onLockRequest(listener: () => void): () => void;
}

export class VaultConflictError extends Error {}

export class KeyStoreError extends Error {
  constructor(
    message: string,
    readonly reason: "cancelled" | "unavailable" | "invalidated" | "failed",
  ) {
    super(message);
  }
}
