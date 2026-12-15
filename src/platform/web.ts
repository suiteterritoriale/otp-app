// Web implementation: vault in IndexedDB, key protected by a passkey (WebAuthn
// PRF extension) or, as a fallback, by a non-extractable browser key.

import { base64UrlDecode, base64UrlEncode, randomBytes, toBufferSource, utf8Encode } from "../core/encoding";
import { a256kwUnwrap, a256kwWrapper, type JweRecipient } from "../core/jwe";
import { idbDelete, idbGet, idbSet } from "./idb";
import { KeyStoreError, VaultConflictError, type KeyStore, type Platform, type ProtectionKind } from "./types";

const VAULT_KEY = "vault";
const BROWSER_KEK_KEY = "browser-kek";
const PRF_HKDF_INFO = utf8Encode("fr.gouv.anct.suite.totp/passkey-kek/v1");

function findRecipient(recipients: JweRecipient[], kid: string): JweRecipient {
  const recipient = recipients.find((r) => r.header.kid === kid && r.header.alg === "A256KW");
  if (!recipient) throw new KeyStoreError("No matching unlock slot", "unavailable");
  return recipient;
}

// ---- Passkey (WebAuthn PRF) ------------------------------------------------

/** HKDF-SHA-256 from the 32-byte PRF output to an AES-KW key. */
async function kekFromPrf(prfOutput: ArrayBuffer): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey("raw", prfOutput, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: PRF_HKDF_INFO },
    ikm,
    { name: "AES-KW", length: 256 },
    false,
    ["wrapKey", "unwrapKey"],
  );
}

function prfFirst(credential: PublicKeyCredential): ArrayBuffer | undefined {
  const first = credential.getClientExtensionResults().prf?.results?.first;
  if (!first) return undefined;
  if (first instanceof ArrayBuffer) return first;
  const view = new Uint8Array(first.buffer, first.byteOffset, first.byteLength);
  return view.slice().buffer;
}

function asKeyStoreError(error: unknown): KeyStoreError {
  if (error instanceof KeyStoreError) return error;
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return new KeyStoreError("Passkey prompt cancelled", "cancelled");
  }
  return new KeyStoreError(error instanceof Error ? error.message : "Passkey error", "failed");
}

async function evaluatePrf(credentialId: Uint8Array, salt: Uint8Array): Promise<ArrayBuffer> {
  const credential = (await navigator.credentials.get({
    publicKey: {
      // No server verifies an assertion here: only the PRF output is used.
      challenge: randomBytes(32),
      allowCredentials: [{ type: "public-key", id: toBufferSource(credentialId) }],
      userVerification: "required",
      timeout: 120000,
      extensions: { prf: { eval: { first: toBufferSource(salt) } } },
    },
  })) as PublicKeyCredential | null;
  const output = credential && prfFirst(credential);
  if (!output) throw new KeyStoreError("This passkey does not support PRF", "unavailable");
  return output;
}

const passkeyStore: KeyStore = {
  kind: "passkey",

  async createSlot() {
    const salt = randomBytes(32);
    const today = new Date().toISOString().slice(0, 10);
    let credential: PublicKeyCredential | null;
    try {
      credential = (await navigator.credentials.create({
        publicKey: {
          rp: { name: "LST Auth" },
          // Dated, so users can tell a new passkey from an older one left
          // behind by a reset before deleting anything.
          user: { id: randomBytes(16), name: `LST Auth ${today}`, displayName: `LST Auth ${today}` },
          challenge: randomBytes(32),
          pubKeyCredParams: [
            { type: "public-key", alg: -7 },
            { type: "public-key", alg: -257 },
          ],
          authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
          timeout: 120000,
          extensions: { prf: { eval: { first: salt } } },
        },
      })) as PublicKeyCredential | null;
    } catch (error) {
      throw asKeyStoreError(error);
    }
    if (!credential) throw new KeyStoreError("No passkey created", "failed");
    const extension = credential.getClientExtensionResults().prf;
    if (!extension?.enabled) {
      throw new KeyStoreError("This passkey does not support PRF", "unavailable");
    }
    const credentialId = new Uint8Array(credential.rawId);
    // Some authenticators only return PRF results on assertion.
    let output = prfFirst(credential);
    if (!output) {
      try {
        output = await evaluatePrf(credentialId, salt);
      } catch (error) {
        throw asKeyStoreError(error);
      }
    }
    return a256kwWrapper(await kekFromPrf(output), {
      kid: "passkey",
      credential_id: base64UrlEncode(credentialId),
      prf_salt: base64UrlEncode(salt),
    });
  },

  async unwrap(recipients) {
    const recipient = findRecipient(recipients, "passkey");
    const { credential_id, prf_salt } = recipient.header;
    if (typeof credential_id !== "string" || typeof prf_salt !== "string") {
      throw new KeyStoreError("Invalid passkey slot", "failed");
    }
    let output: ArrayBuffer;
    try {
      output = await evaluatePrf(base64UrlDecode(credential_id), base64UrlDecode(prf_salt));
    } catch (error) {
      throw asKeyStoreError(error);
    }
    return a256kwUnwrap(recipient, await kekFromPrf(output));
  },

  async destroy() {
    // Passkeys live in the user's password manager; we cannot delete them.
  },
};

// ---- Browser key (no user verification) -------------------------------------

const browserStore: KeyStore = {
  kind: "browser",

  async createSlot() {
    const kek = await crypto.subtle.generateKey({ name: "AES-KW", length: 256 }, false, [
      "wrapKey",
      "unwrapKey",
    ]);
    await idbSet(BROWSER_KEK_KEY, kek);
    return a256kwWrapper(kek, { kid: "browser" });
  },

  async unwrap(recipients) {
    const kek = await idbGet<CryptoKey>(BROWSER_KEK_KEY);
    if (!kek) throw new KeyStoreError("Browser key missing", "invalidated");
    return a256kwUnwrap(findRecipient(recipients, "browser"), kek);
  },

  async destroy() {
    await idbDelete(BROWSER_KEK_KEY);
  },
};

// ---- Platform ----------------------------------------------------------------

const vaultChannel = typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel("vault");

async function withVaultLock<T>(action: () => Promise<T>): Promise<T> {
  // Web Locks: Chrome 69, Firefox 96, Safari 15.4. Without it the
  // comparison in writeVault still catches most conflicts.
  return navigator.locks ? await navigator.locks.request("vault", action) : action();
}

export const webPlatform: Platform = {
  name: "web",

  async availableProtections() {
    const kinds: ProtectionKind[] = [];
    if (typeof PublicKeyCredential !== "undefined" && window.isSecureContext) {
      kinds.push("passkey");
    }
    kinds.push("browser");
    return kinds;
  },

  keyStore(kind) {
    if (kind === "passkey") return passkeyStore;
    if (kind === "browser") return browserStore;
    throw new KeyStoreError("Unsupported on the web", "unavailable");
  },

  async readVault() {
    return (await idbGet<string>(VAULT_KEY)) ?? null;
  },

  async writeVault(serialized, previous) {
    // Compare and swap under a lock shared by every tab of this origin, so a
    // tab holding an outdated vault cannot overwrite another tab's changes.
    await withVaultLock(async () => {
      if (((await idbGet<string>(VAULT_KEY)) ?? null) !== previous) {
        throw new VaultConflictError("The vault was changed in another tab");
      }
      await idbSet(VAULT_KEY, serialized);
    });
    vaultChannel?.postMessage("changed");
    // Ask the browser not to evict our data under storage pressure. Not
    // awaited: Firefox may show a prompt.
    void navigator.storage?.persist?.().catch(() => false);
  },

  async deleteVault() {
    await withVaultLock(() => idbDelete(VAULT_KEY));
    vaultChannel?.postMessage("changed");
  },

  onVaultChange(listener) {
    if (!vaultChannel) return () => {};
    const channel = vaultChannel;
    channel.addEventListener("message", listener);
    return () => channel.removeEventListener("message", listener);
  },

  async copySensitive(text, clearAfterSeconds) {
    if (typeof text !== "string" && typeof ClipboardItem !== "undefined") {
      // Safari only allows a write started during the click: hand it the
      // pending value instead of awaiting it first.
      const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    } else {
      await navigator.clipboard.writeText(await text);
    }
    const value = await text;
    window.setTimeout(async () => {
      try {
        // Reading the clipboard back would show a permission prompt or a
        // "Paste" bubble 30 s later: only clear when reading is already allowed.
        const permission = await navigator.permissions.query({ name: "clipboard-read" as PermissionName });
        if (permission.state === "granted" && (await navigator.clipboard.readText()) === value) {
          await navigator.clipboard.writeText("");
        }
      } catch {
        // Not supported by this browser (Firefox, Safari): the code stays.
      }
    }, clearAfterSeconds * 1000);
  },

  async saveFile(filename, content, mimeType) {
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    // The page cannot know whether the user then cancelled a save dialog.
    return true;
  },

  onScreenCaptureChange() {
    return () => {};
  },

  onLockRequest() {
    return () => {};
  },
};
