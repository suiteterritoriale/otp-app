// Key stores whose wrapping key never enters the page: the mobile native code
// and the desktop main process wrap the content key with AES-256-GCM, stored
// as an A256GCMKW recipient identified by its kid.

import { base64Decode, base64Encode } from "../core/encoding";
import { a256gcmkwRecipient, importCek, readA256gcmkw } from "../core/jwe";
import { KeyStoreError, type KeyStore } from "./types";

/** AES-GCM output, standard base64. */
export interface WrappedKey {
  iv: string;
  tag: string;
  encryptedKey: string;
}

/** Operations done outside the page. They throw KeyStoreError. */
export interface KeyBackend {
  create(): Promise<void>;
  destroy(): Promise<void>;
  /** Wraps a base64 content key. May prompt the user. */
  wrap(key: string): Promise<WrappedKey>;
  /** Returns the base64 content key. May prompt the user. */
  unwrap(wrapped: WrappedKey): Promise<string>;
}

export function gcmKwKeyStore(kind: "device" | "browser", backend: KeyBackend): KeyStore {
  return {
    kind,

    async createSlot() {
      await backend.create();
      return async (cek) => {
        const wrapped = await backend.wrap(base64Encode(cek));
        return a256gcmkwRecipient(
          {
            iv: base64Decode(wrapped.iv),
            tag: base64Decode(wrapped.tag),
            encryptedKey: base64Decode(wrapped.encryptedKey),
          },
          { kid: kind },
        );
      };
    },

    async unwrap(recipients) {
      const recipient = recipients.find((r) => r.header.kid === kind);
      if (!recipient) throw new KeyStoreError("No matching unlock slot", "unavailable");
      const { iv, tag, encryptedKey } = readA256gcmkw(recipient);
      const raw = base64Decode(
        await backend.unwrap({
          iv: base64Encode(iv),
          tag: base64Encode(tag),
          encryptedKey: base64Encode(encryptedKey),
        }),
      );
      try {
        return await importCek(raw);
      } finally {
        raw.fill(0);
      }
    },

    destroy: () => backend.destroy(),
  };
}
