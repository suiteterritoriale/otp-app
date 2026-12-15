// iOS / Android implementation, backed by the NativeVault Capacitor plugin
// that ships inside the app (android/.../NativeVaultPlugin.java,
// ios/App/App/NativeVaultPlugin.swift).

import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { gcmKwKeyStore, type WrappedKey } from "./gcmkw-store";
import { KeyStoreError, type Platform } from "./types";

interface NativeVaultPlugin {
  /** Whether a device passcode is set, which the key store requires. */
  getStatus(): Promise<{ deviceSecure: boolean }>;
  /** Creates (or replaces) the key wrapping key. */
  createKey(): Promise<void>;
  deleteKey(): Promise<void>;
  /** AES-256-GCM wrap with the key store key. Prompts for biometrics or passcode. */
  wrapKey(options: { key: string; reason: string }): Promise<WrappedKey>;
  /** Prompts for biometrics or passcode. */
  unwrapKey(options: WrappedKey & { reason: string }): Promise<{ key: string }>;
  readVault(): Promise<{ data: string | null }>;
  writeVault(options: { data: string }): Promise<void>;
  deleteVault(): Promise<void>;
  copySensitive(options: { text: string; clearAfterSeconds: number }): Promise<void>;
  saveFile(options: { filename: string; data: string; mimeType: string }): Promise<void>;
  addListener(
    event: "screenCaptureChanged",
    listener: (state: { captured: boolean }) => void,
  ): Promise<PluginListenerHandle>;
}

const NativeVault = registerPlugin<NativeVaultPlugin>("NativeVault");

/** Error codes set by the native code with call.reject(message, code). */
function asKeyStoreError(error: unknown): KeyStoreError {
  const code = (error as { code?: string }).code;
  const message = error instanceof Error ? error.message : "Key store error";
  switch (code) {
    case "CANCELLED":
      return new KeyStoreError(message, "cancelled");
    case "NOT_SECURE":
      return new KeyStoreError(message, "unavailable");
    case "KEY_INVALIDATED":
      return new KeyStoreError(message, "invalidated");
    default:
      return new KeyStoreError(message, "failed");
  }
}

let unlockReason = "Unlock your accounts";

/** Localized text for the system prompt, set by the UI layer. */
export function setNativeUnlockReason(reason: string): void {
  unlockReason = reason;
}

async function native<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    throw asKeyStoreError(error);
  }
}

const deviceStore = gcmKwKeyStore("device", {
  create: () => native(() => NativeVault.createKey()),
  wrap: (key) => native(() => NativeVault.wrapKey({ key, reason: unlockReason })),
  unwrap: (wrapped) => native(async () => (await NativeVault.unwrapKey({ ...wrapped, reason: unlockReason })).key),
  destroy: () => NativeVault.deleteKey(),
});

export const nativePlatform: Platform = {
  name: Capacitor.getPlatform() === "ios" ? "ios" : "android",

  async availableProtections() {
    const { deviceSecure } = await NativeVault.getStatus();
    return deviceSecure ? ["device"] : [];
  },

  keyStore(kind) {
    if (kind !== "device") throw new KeyStoreError("Unsupported on mobile", "unavailable");
    return deviceStore;
  },

  async readVault() {
    return (await NativeVault.readVault()).data;
  },

  // A single app instance writes the vault: no conflict to check.
  async writeVault(serialized) {
    await NativeVault.writeVault({ data: serialized });
  },

  async deleteVault() {
    await NativeVault.deleteVault();
  },

  onVaultChange() {
    return () => {};
  },

  async copySensitive(text, clearAfterSeconds) {
    await NativeVault.copySensitive({ text: await text, clearAfterSeconds });
  },

  async saveFile(filename, content, mimeType) {
    try {
      await NativeVault.saveFile({ filename, data: content, mimeType });
      return true;
    } catch (error) {
      if ((error as { code?: string }).code === "CANCELLED") return false;
      throw error;
    }
  },

  onScreenCaptureChange(listener) {
    const handle = NativeVault.addListener("screenCaptureChanged", (state) => listener(state.captured));
    return () => {
      void handle.then((h) => h.remove());
    };
  },

  // The app locks through Capacitor's pause events (vault-context.tsx).
  onLockRequest() {
    return () => {};
  },
};
