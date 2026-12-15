// Desktop implementation (Electron): the main process keeps the vault file and
// the key encryption keys, see desktop/src/main.ts. This side only talks to
// the API the preload script exposes as window.lstDesktop.

import type { DesktopBridge, DesktopResult, DesktopSlot } from "../../desktop/src/bridge";
import { gcmKwKeyStore } from "./gcmkw-store";
import { KeyStoreError, VaultConflictError, type Platform, type PlatformName } from "./types";

declare global {
  interface Window {
    lstDesktop?: DesktopBridge;
  }
}

let unlockReason = "unlock your accounts";

/** Localized text completing "LST Auth is trying to ..." (macOS prompt). */
export function setDesktopUnlockReason(reason: string): void {
  unlockReason = reason;
}

function keyResult<T>(result: DesktopResult<T>): T {
  if (result.ok) return result.value;
  switch (result.code) {
    case "CANCELLED":
      throw new KeyStoreError(result.message, "cancelled");
    case "NOT_SECURE":
      throw new KeyStoreError(result.message, "unavailable");
    case "KEY_INVALIDATED":
      throw new KeyStoreError(result.message, "invalidated");
    default:
      throw new KeyStoreError(result.message, "failed");
  }
}

function value<T>(result: DesktopResult<T>): T {
  if (result.ok) return result.value;
  if (result.code === "CONFLICT") throw new VaultConflictError(result.message);
  throw new Error(result.message);
}

function slotStore(bridge: DesktopBridge, slot: DesktopSlot) {
  return gcmKwKeyStore(slot, {
    create: async () => void keyResult(await bridge.createKey(slot)),
    destroy: async () => void keyResult(await bridge.deleteKey(slot)),
    wrap: async (key) => keyResult(await bridge.wrapKey(slot, key, unlockReason)),
    unwrap: async (wrapped) => keyResult(await bridge.unwrapKey(slot, wrapped, unlockReason)),
  });
}

const NAMES: Record<DesktopBridge["os"], PlatformName> = { darwin: "macos", win32: "windows", linux: "linux" };

export function createDesktopPlatform(bridge: DesktopBridge): Platform {
  const stores = { device: slotStore(bridge, "device"), browser: slotStore(bridge, "browser") };
  return {
    name: NAMES[bridge.os],

    async availableProtections() {
      const status = await bridge.status();
      return status.ok && status.value.device ? ["device", "browser"] : ["browser"];
    },

    keyStore(kind) {
      if (kind === "passkey") throw new KeyStoreError("Passkeys are not used on desktop", "unavailable");
      return stores[kind];
    },

    async readVault() {
      return value(await bridge.readVault());
    },

    async writeVault(serialized, previous) {
      value(await bridge.writeVault(serialized, previous));
    },

    async deleteVault() {
      value(await bridge.deleteVault());
    },

    // A single app instance runs (single instance lock in the main process).
    onVaultChange() {
      return () => {};
    },

    async copySensitive(text, clearAfterSeconds) {
      value(await bridge.copySensitive(await text, clearAfterSeconds));
    },

    async saveFile(filename, content) {
      return value(await bridge.saveFile(filename, content));
    },

    // The window is excluded from capture instead (setContentProtection).
    onScreenCaptureChange() {
      return () => {};
    },

    onLockRequest(listener) {
      return bridge.onLockRequest(listener);
    },
  };
}
