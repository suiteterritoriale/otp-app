// Vault key wrapping in the main process. The renderer sends the 32-byte
// content key (as mobile apps do over their native bridge); the key
// encryption key (KEK) only exists here, briefly, and never reaches the page.

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import type { DesktopErrorCode, WrappedKey } from "./bridge.js";
import { DesktopFailure } from "./errors.js";
import { writeFileAtomic } from "./files.js";

export const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Where the KEK of a slot comes from. */
export interface KekSource {
  available(): Promise<boolean>;
  create(): Promise<void>;
  /** Returns a new buffer the caller zeroes. May prompt the user. */
  read(reason: string): Promise<Buffer>;
  destroy(): Promise<void>;
}

export function decodeKey(base64: string, bytes: number): Buffer {
  const decoded = Buffer.from(base64, "base64");
  // Buffer.from silently skips invalid characters: check the round trip.
  if (decoded.length !== bytes || decoded.toString("base64") !== base64) {
    decoded.fill(0);
    throw new DesktopFailure("Invalid key encoding", "FAILED");
  }
  return decoded;
}

export async function wrapWith(source: KekSource, key: Buffer, reason: string): Promise<WrappedKey> {
  const kek = await source.read(reason);
  try {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", kek, iv, { authTagLength: TAG_BYTES });
    const encryptedKey = Buffer.concat([cipher.update(key), cipher.final()]);
    return {
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      encryptedKey: encryptedKey.toString("base64"),
    };
  } finally {
    kek.fill(0);
  }
}

/** Returns a new buffer the caller zeroes. */
export async function unwrapWith(source: KekSource, wrapped: WrappedKey, reason: string): Promise<Buffer> {
  const iv = decodeKey(wrapped.iv, IV_BYTES);
  const tag = decodeKey(wrapped.tag, TAG_BYTES);
  const encryptedKey = decodeKey(wrapped.encryptedKey, KEY_BYTES);
  const kek = await source.read(reason);
  try {
    const decipher = createDecipheriv("aes-256-gcm", kek, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encryptedKey), decipher.final()]);
  } catch {
    // The key store now holds another key (recreated, or Windows Hello reset).
    throw new DesktopFailure("The key does not match", "KEY_INVALIDATED");
  } finally {
    kek.fill(0);
  }
}

// ---- Device slot: native addon (desktop/native) ------------------------------

/** The addon built from desktop/native/darwin.m or win32.cpp. */
export interface NativeAddon {
  isAvailable(): Promise<boolean>;
  /** Creates or replaces the key. Windows Hello prompts. */
  createKey(): Promise<void>;
  /**
   * Prompts the user. macOS: returns the KEK kept in the Keychain. Windows:
   * returns the Windows Hello signature of `challenge`.
   */
  useKey(reason: string, challenge: Buffer): Promise<Buffer>;
  deleteKey(): Promise<void>;
  /** Writes text to the clipboard flagged as concealed / excluded from history. */
  writeSensitiveText(text: string): void;
}

const NATIVE_CODES: readonly DesktopErrorCode[] = ["CANCELLED", "NOT_SECURE", "KEY_INVALIDATED", "FAILED"];

/** The addon rejects with errors carrying one of NATIVE_CODES. */
function fromNative(error: unknown): DesktopFailure {
  const code = (error as { code?: unknown }).code;
  const message = error instanceof Error ? error.message : "Key store error";
  return new DesktopFailure(message, NATIVE_CODES.find((known) => known === code) ?? "FAILED");
}

async function native<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    throw fromNative(error);
  }
}

// The secret is the Windows Hello key in the TPM; the challenge is public.
export const WINDOWS_HELLO_CHALLENGE = Buffer.from("fr.gouv.anct.suite.totp/windows-hello-challenge/v1");
const WINDOWS_HELLO_INFO = Buffer.from("fr.gouv.anct.suite.totp/windows-hello-kek/v1");

/**
 * Windows Hello keys can only sign. RSASSA-PKCS1-v1_5 signatures are
 * deterministic, so the signature of a fixed challenge is a stable secret that
 * only this TPM key can produce after the user verified (KeePassXC and
 * Bitwarden use the same scheme).
 */
export function kekFromSignature(signature: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", signature, Buffer.alloc(0), WINDOWS_HELLO_INFO, KEY_BYTES));
}

export function deviceKekSource(addon: NativeAddon, os: NodeJS.Platform): KekSource {
  return {
    available: () => native(() => addon.isAvailable()),
    create: () => native(() => addon.createKey()),
    async read(reason) {
      if (os === "darwin") {
        const kek = await native(() => addon.useKey(reason, Buffer.alloc(0)));
        if (kek.length !== KEY_BYTES) {
          kek.fill(0);
          throw new DesktopFailure("Invalid key", "FAILED");
        }
        return kek;
      }
      const signature = await native(() => addon.useKey(reason, WINDOWS_HELLO_CHALLENGE));
      try {
        return kekFromSignature(signature);
      } finally {
        signature.fill(0);
      }
    },
    destroy: () => native(() => addon.deleteKey()),
  };
}

// ---- Browser slot: OS keyring, no user verification --------------------------

/** The subset of Electron's safeStorage used here. */
export interface SafeStorage {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

interface StoredKek {
  v: 1;
  /** Whether `data` was encrypted by safeStorage (keyring, Keychain, DPAPI). */
  protected: boolean;
  data: string;
}

/**
 * The KEK is a file in the app data, encrypted by Electron's safeStorage when
 * the OS offers it (Keychain, DPAPI, Secret Service / KWallet). Any program
 * running as the same user can still get it: this is the "no protection"
 * mode, as in the browser.
 */
export function keyringKekSource(file: string, storage: SafeStorage): KekSource {
  return {
    available: async () => true,

    async create() {
      const kek = randomBytes(KEY_BYTES);
      const encoded = kek.toString("base64");
      kek.fill(0);
      const protect = storage.isEncryptionAvailable();
      const stored: StoredKek = {
        v: 1,
        protected: protect,
        data: protect ? storage.encryptString(encoded).toString("base64") : encoded,
      };
      await writeFileAtomic(file, JSON.stringify(stored));
    },

    async read() {
      let stored: StoredKek;
      try {
        stored = JSON.parse(await readFile(file, "utf8")) as StoredKek;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new DesktopFailure("Key file missing", "KEY_INVALIDATED");
        }
        throw new DesktopFailure("Key file unreadable", "FAILED");
      }
      if (stored.v !== 1 || typeof stored.data !== "string") {
        throw new DesktopFailure("Unknown key file format", "FAILED");
      }
      let encoded: string;
      try {
        encoded = stored.protected ? storage.decryptString(Buffer.from(stored.data, "base64")) : stored.data;
      } catch {
        // The keyring entry is gone (other OS account, keyring reset).
        throw new DesktopFailure("Keyring cannot decrypt the key", "KEY_INVALIDATED");
      }
      return decodeKey(encoded, KEY_BYTES);
    },

    async destroy() {
      await rm(file, { force: true });
    },
  };
}
