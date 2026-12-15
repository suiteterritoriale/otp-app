// iOS / Android implementation, backed by the NativeVault Capacitor plugin
// that ships inside the app (android/.../NativeVaultPlugin.java,
// ios/App/App/NativeVaultPlugin.swift).

import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { base64Decode, base64Encode } from "../core/encoding";
import { a256gcmkwRecipient, importCek, readA256gcmkw, type JweRecipient } from "../core/jwe";
import { KeyStoreError, type KeyStore, type Platform } from "./types";

interface WrappedKey {
  /** Standard base64. */
  iv: string;
  tag: string;
  encryptedKey: string;
}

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

const deviceStore: KeyStore = {
  kind: "device",

  async createSlot() {
    try {
      await NativeVault.createKey();
    } catch (error) {
      throw asKeyStoreError(error);
    }
    return async (cek) => {
      let wrapped: WrappedKey;
      try {
        wrapped = await NativeVault.wrapKey({ key: base64Encode(cek), reason: unlockReason });
      } catch (error) {
        throw asKeyStoreError(error);
      }
      return a256gcmkwRecipient(
        {
          iv: base64Decode(wrapped.iv),
          tag: base64Decode(wrapped.tag),
          encryptedKey: base64Decode(wrapped.encryptedKey),
        },
        { kid: "device" },
      );
    };
  },

  async unwrap(recipients: JweRecipient[]) {
    const recipient = recipients.find((r) => r.header.kid === "device");
    if (!recipient) throw new KeyStoreError("No matching unlock slot", "unavailable");
    const { iv, tag, encryptedKey } = readA256gcmkw(recipient);
    let raw: Uint8Array;
    try {
      const result = await NativeVault.unwrapKey({
        iv: base64Encode(iv),
        tag: base64Encode(tag),
        encryptedKey: base64Encode(encryptedKey),
        reason: unlockReason,
      });
      raw = base64Decode(result.key);
    } catch (error) {
      throw asKeyStoreError(error);
    }
    try {
      return await importCek(raw);
    } finally {
      raw.fill(0);
    }
  },

  async destroy() {
    await NativeVault.deleteKey();
  },
};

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
};
