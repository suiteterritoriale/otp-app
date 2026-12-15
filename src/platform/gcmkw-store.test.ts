import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { gcmKwKeyStore, type KeyBackend } from "./gcmkw-store";
import { KeyStoreError } from "./types";

/** Wraps with AES-256-GCM like the native code and the desktop main process. */
function backend(kek = randomBytes(32)) {
  const calls = { create: vi.fn(), destroy: vi.fn() };
  const store: KeyBackend = {
    create: async () => calls.create(),
    destroy: async () => calls.destroy(),
    async wrap(key) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", kek, iv);
      const encryptedKey = Buffer.concat([cipher.update(Buffer.from(key, "base64")), cipher.final()]);
      return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), encryptedKey: encryptedKey.toString("base64") };
    },
    async unwrap(wrapped) {
      const decipher = createDecipheriv("aes-256-gcm", kek, Buffer.from(wrapped.iv, "base64"));
      decipher.setAuthTag(Buffer.from(wrapped.tag, "base64"));
      return Buffer.concat([decipher.update(Buffer.from(wrapped.encryptedKey, "base64")), decipher.final()]).toString("base64");
    },
  };
  return { store, calls };
}

async function encryptWith(key: CryptoKey, iv: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, new Uint8Array([1, 2, 3])));
}

describe("gcmKwKeyStore", () => {
  it("creates the key, then stores an A256GCMKW recipient that unwraps to the same CEK", async () => {
    const { store, calls } = backend();
    const keyStore = gcmKwKeyStore("browser", store);
    const wrap = await keyStore.createSlot();
    expect(calls.create).toHaveBeenCalledOnce();
    const cek = randomBytes(32);
    const recipient = await wrap(new Uint8Array(cek));
    expect(recipient.header).toMatchObject({ kid: "browser", alg: "A256GCMKW" });

    const unwrapped = await keyStore.unwrap([recipient]);
    const iv = randomBytes(12);
    const expected = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
    expect(await encryptWith(unwrapped, iv)).toEqual(await encryptWith(expected, iv));
  });

  it("only uses the recipient of its own kind", async () => {
    const { store } = backend();
    const device = gcmKwKeyStore("device", store);
    const recipient = await (await device.createSlot())(new Uint8Array(randomBytes(32)));
    await expect(gcmKwKeyStore("browser", store).unwrap([recipient])).rejects.toMatchObject({ reason: "unavailable" });
    await expect(gcmKwKeyStore("browser", store).unwrap([recipient])).rejects.toBeInstanceOf(KeyStoreError);
  });

  it("forgets the key", async () => {
    const { store, calls } = backend();
    await gcmKwKeyStore("device", store).destroy();
    expect(calls.destroy).toHaveBeenCalledOnce();
  });
});
