import { describe, expect, it } from "vitest";
import { randomBytes, utf8Encode } from "./encoding";
import { BACKUP_TYP, newEntryId, type Entry } from "./entries";
import { a256kwUnwrap, a256kwWrapper, encryptJwe, JweError } from "./jwe";
import { hotp, totp } from "./otp";
import { parseVault, VaultError, VaultSession } from "./vault";

async function kwKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new Uint8Array(raw), "AES-KW", false, ["wrapKey", "unwrapKey"]);
}

const ENTRY: Entry = {
  id: newEntryId(),
  params: {
    type: "totp", issuer: "Example", account: "alice", secret: utf8Encode("12345678901234567890"),
    algorithm: "SHA1", digits: 8, period: 30, counter: 0,
  },
};

describe("VaultSession", () => {
  it("creates, persists, unlocks and computes codes", async () => {
    const raw = randomBytes(32);
    const { serialized } = await VaultSession.create([a256kwWrapper(await kwKey(raw), { kid: "test" })], [ENTRY]);
    expect(serialized).not.toContain("alice");

    const session = await VaultSession.unlock(serialized, async (recipients) =>
      a256kwUnwrap(recipients[0], await kwKey(raw)),
    );
    expect(session.accounts).toHaveLength(1);
    const account = session.accounts[0];
    expect(account).not.toHaveProperty("secret");
    expect(account.key.extractable).toBe(false);
    expect(await totp(account.key, 59, account.period, account.digits)).toBe("94287082");
  });

  it("updates entries and keeps the same unlock slots", async () => {
    const raw = randomBytes(32);
    const { session, serialized } = await VaultSession.create([a256kwWrapper(await kwKey(raw))]);
    expect(session.accounts).toHaveLength(0);

    const updated = await session.update((entries) => [
      ...entries,
      ENTRY,
      { ...ENTRY, id: newEntryId(), params: { ...ENTRY.params, type: "hotp", counter: 1 } },
    ]);
    expect(parseVault(updated).jwe.recipients).toEqual(parseVault(serialized).jwe.recipients);
    expect(session.accounts).toHaveLength(2);
    expect(await hotp(session.accounts[1].key, 1, 6)).toBe("287082");

    const reopened = await VaultSession.unlock(updated, async (r) => a256kwUnwrap(r[0], await kwKey(raw)));
    expect((await reopened.readEntries()).map((e) => e.params)).toEqual(
      (await session.readEntries()).map((e) => e.params),
    );
  });

  it("serializes concurrent updates", async () => {
    const { session } = await VaultSession.create([a256kwWrapper(await kwKey(randomBytes(32)))]);
    const add = (n: number) =>
      session.update((entries) => [...entries, { ...ENTRY, id: newEntryId(), params: { ...ENTRY.params, account: `u${n}` } }]);
    await Promise.all([add(1), add(2), add(3)]);
    expect(session.accounts.map((a) => a.account).sort()).toEqual(["u1", "u2", "u3"]);
  });

  it("a failed update leaves the vault unchanged and does not block the next one", async () => {
    const { session } = await VaultSession.create([a256kwWrapper(await kwKey(randomBytes(32)))], [ENTRY]);
    await expect(
      session.update(() => {
        throw new Error("change failed");
      }),
    ).rejects.toThrow("change failed");
    expect(session.accounts).toHaveLength(1);
    await session.update((entries) => [...entries, { ...ENTRY, id: newEntryId() }]);
    expect(session.accounts).toHaveLength(2);
  });

  it("refuses a backup passed as a vault", async () => {
    const { jwe } = await encryptJwe(
      { enc: "A256GCM", typ: BACKUP_TYP },
      [a256kwWrapper(await kwKey(randomBytes(32)))],
      utf8Encode("{}"),
    );
    expect(() => parseVault(JSON.stringify(jwe))).toThrow(VaultError);
  });

  it("refuses to unlock with another key", async () => {
    const { serialized } = await VaultSession.create([a256kwWrapper(await kwKey(randomBytes(32)))], [ENTRY]);
    await expect(
      VaultSession.unlock(serialized, async (r) => a256kwUnwrap(r[0], await kwKey(randomBytes(32)))),
    ).rejects.toThrow(JweError);
  });

  it("refuses a backup file or garbage as a vault", () => {
    expect(() => parseVault("nope")).toThrow(VaultError);
  });

  it("requires at least one slot", async () => {
    await expect(VaultSession.create([])).rejects.toThrow(VaultError);
  });
});
