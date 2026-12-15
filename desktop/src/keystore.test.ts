import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopFailure } from "./errors";
import {
  decodeKey,
  deviceKekSource,
  kekFromSignature,
  keyringKekSource,
  unwrapWith,
  WINDOWS_HELLO_CHALLENGE,
  wrapWith,
  type KekSource,
  type NativeAddon,
  type SafeStorage,
} from "./keystore";

/** A source returning copies of `kek`, keeping the buffers it handed out. */
function fixedSource(kek: Buffer) {
  const handedOut: Buffer[] = [];
  const source: KekSource = {
    available: async () => true,
    create: async () => {},
    read: vi.fn(async () => {
      const copy = Buffer.from(kek);
      handedOut.push(copy);
      return copy;
    }),
    destroy: async () => {},
  };
  return { source, handedOut };
}

async function failure(promise: Promise<unknown>): Promise<DesktopFailure> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DesktopFailure) return error;
    throw error;
  }
  throw new Error("Expected a failure");
}

describe("wrapWith / unwrapWith", () => {
  it("round-trips a key and zeroes every KEK copy", async () => {
    const { source, handedOut } = fixedSource(randomBytes(32));
    const cek = randomBytes(32);
    const wrapped = await wrapWith(source, cek, "reason");
    expect(Buffer.from(wrapped.encryptedKey, "base64")).not.toEqual(cek);
    expect(await unwrapWith(source, wrapped, "reason")).toEqual(cek);
    expect(handedOut).toHaveLength(2);
    for (const kek of handedOut) expect(kek.every((byte) => byte === 0)).toBe(true);
  });

  it("passes the reason to the source", async () => {
    const { source } = fixedSource(randomBytes(32));
    await wrapWith(source, randomBytes(32), "unlock your accounts");
    expect(source.read).toHaveBeenCalledWith("unlock your accounts");
  });

  it("uses a new IV for every wrap", async () => {
    const { source } = fixedSource(randomBytes(32));
    const cek = randomBytes(32);
    const first = await wrapWith(source, cek, "");
    const second = await wrapWith(source, cek, "");
    expect(first.iv).not.toBe(second.iv);
    expect(first.encryptedKey).not.toBe(second.encryptedKey);
  });

  it("reports another KEK as an invalidated key", async () => {
    const wrapped = await wrapWith(fixedSource(randomBytes(32)).source, randomBytes(32), "");
    const error = await failure(unwrapWith(fixedSource(randomBytes(32)).source, wrapped, ""));
    expect(error.code).toBe("KEY_INVALIDATED");
  });

  it("detects a modified tag", async () => {
    const { source } = fixedSource(randomBytes(32));
    const wrapped = await wrapWith(source, randomBytes(32), "");
    const tag = Buffer.from(wrapped.tag, "base64");
    tag[0] ^= 1;
    const error = await failure(unwrapWith(source, { ...wrapped, tag: tag.toString("base64") }, ""));
    expect(error.code).toBe("KEY_INVALIDATED");
  });

  it("checks the wrapped key before prompting the user", async () => {
    const { source } = fixedSource(randomBytes(32));
    const wrapped = await wrapWith(source, randomBytes(32), "");
    vi.mocked(source.read).mockClear();
    const error = await failure(unwrapWith(source, { ...wrapped, iv: Buffer.alloc(16).toString("base64") }, ""));
    expect(error.code).toBe("FAILED");
    expect(source.read).not.toHaveBeenCalled();
  });
});

describe("decodeKey", () => {
  it("accepts canonical base64 of the expected length", () => {
    const key = randomBytes(32);
    expect(decodeKey(key.toString("base64"), 32)).toEqual(key);
  });

  it.each([
    ["too short", Buffer.alloc(31).toString("base64")],
    ["too long", Buffer.alloc(33).toString("base64")],
    ["invalid characters", `${Buffer.alloc(32).toString("base64").slice(0, -2)}!=`],
    ["base64url", Buffer.alloc(32, 0xff).toString("base64url")],
    ["whitespace", ` ${Buffer.alloc(32).toString("base64")}`],
  ])("rejects %s", (_name, input) => {
    expect(() => decodeKey(input, 32)).toThrow(DesktopFailure);
  });
});

function fakeAddon(overrides: Partial<NativeAddon> = {}): NativeAddon {
  return {
    isAvailable: async () => true,
    createKey: async () => {},
    useKey: async () => randomBytes(32),
    deleteKey: async () => {},
    writeSensitiveText: () => {},
    ...overrides,
  };
}

describe("deviceKekSource", () => {
  it("macOS: returns the Keychain key as is", async () => {
    const key = randomBytes(32);
    const useKey = vi.fn(async () => Buffer.from(key));
    const kek = await deviceKekSource(fakeAddon({ useKey }), "darwin").read("unlock your accounts");
    expect(kek).toEqual(key);
    expect(useKey).toHaveBeenCalledWith("unlock your accounts", Buffer.alloc(0));
  });

  it("macOS: refuses and zeroes a key of the wrong size", async () => {
    const returned = randomBytes(16);
    const error = await failure(deviceKekSource(fakeAddon({ useKey: async () => returned }), "darwin").read(""));
    expect(error.code).toBe("FAILED");
    expect(returned.every((byte) => byte === 0)).toBe(true);
  });

  it("Windows: derives the KEK from the signature of the fixed challenge, then zeroes it", async () => {
    const signature = randomBytes(256);
    const expected = kekFromSignature(Buffer.from(signature));
    const useKey = vi.fn(async () => signature);
    const kek = await deviceKekSource(fakeAddon({ useKey }), "win32").read("");
    expect(kek).toEqual(expected);
    expect(kek).toHaveLength(32);
    expect(useKey).toHaveBeenCalledWith("", WINDOWS_HELLO_CHALLENGE);
    expect(signature.every((byte) => byte === 0)).toBe(true);
  });

  it("Windows: the KEK is not the signature hash and depends on every signature byte", () => {
    const signature = randomBytes(256);
    const kek = kekFromSignature(signature);
    expect(kek).not.toEqual(createHash("sha256").update(signature).digest());
    const changed = Buffer.from(signature);
    changed[255] ^= 1;
    expect(kekFromSignature(changed)).not.toEqual(kek);
    expect(kekFromSignature(Buffer.from(signature))).toEqual(kek);
  });

  it.each(["CANCELLED", "NOT_SECURE", "KEY_INVALIDATED", "FAILED"])("keeps the %s code of the addon", async (code) => {
    const rejected = Object.assign(new Error("native"), { code });
    const source = deviceKekSource(fakeAddon({ useKey: async () => Promise.reject(rejected) }), "darwin");
    expect((await failure(source.read(""))).code).toBe(code);
  });

  it("reports unknown addon errors as FAILED", async () => {
    const rejected = Object.assign(new Error("native"), { code: "CONFLICT" });
    const source = deviceKekSource(fakeAddon({ createKey: async () => Promise.reject(rejected) }), "win32");
    expect((await failure(source.create())).code).toBe("FAILED");
  });
});

describe("keyringKekSource", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function keyFile(): string {
    const dir = mkdtempSync(join(tmpdir(), "lst-keyring-"));
    dirs.push(dir);
    return join(dir, "keyring-key.json");
  }
  const reversing: SafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from([...text].reverse().join("")),
    decryptString: (data) => [...data.toString()].reverse().join(""),
  };

  it("creates a key file readable by the user only, then reads the same key", async () => {
    const file = keyFile();
    const source = keyringKekSource(file, reversing);
    await source.create();
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    expect(stored.protected).toBe(true);
    const first = await source.read("");
    expect(first).toHaveLength(32);
    // Encrypted by safeStorage: the key is not in the file.
    expect(stored.data).not.toBe(first.toString("base64"));
    expect(await source.read("")).toEqual(first);
  });

  it("creates a new key each time", async () => {
    const source = keyringKekSource(keyFile(), reversing);
    await source.create();
    const first = await source.read("");
    await source.create();
    expect(await source.read("")).not.toEqual(first);
  });

  it("stores the key unprotected when the OS has no keyring", async () => {
    const file = keyFile();
    const storage = { ...reversing, isEncryptionAvailable: () => false, encryptString: vi.fn() };
    const source = keyringKekSource(file, storage);
    await source.create();
    expect(storage.encryptString).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(file, "utf8")).protected).toBe(false);
    expect(await source.read("")).toHaveLength(32);
  });

  it("reports a missing or undecryptable key as invalidated", async () => {
    const file = keyFile();
    expect((await failure(keyringKekSource(file, reversing).read(""))).code).toBe("KEY_INVALIDATED");
    await keyringKekSource(file, reversing).create();
    const broken = {
      ...reversing,
      decryptString: () => {
        throw new Error("keyring");
      },
    };
    expect((await failure(keyringKekSource(file, broken).read(""))).code).toBe("KEY_INVALIDATED");
  });

  it("refuses an unknown file format", async () => {
    const file = keyFile();
    const source = keyringKekSource(file, reversing);
    await source.create();
    const { writeFileSync } = await import("node:fs");
    writeFileSync(file, JSON.stringify({ v: 2, protected: false, data: "" }));
    expect((await failure(source.read(""))).code).toBe("FAILED");
    writeFileSync(file, "not json");
    expect((await failure(source.read(""))).code).toBe("FAILED");
  });

  it("forgets the key", async () => {
    const file = keyFile();
    const source = keyringKekSource(file, reversing);
    await source.create();
    await source.destroy();
    expect((await failure(source.read(""))).code).toBe("KEY_INVALIDATED");
    await source.destroy();
  });
});
