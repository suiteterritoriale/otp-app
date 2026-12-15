import * as jose from "jose";
import { describe, expect, it } from "vitest";
import {
  BACKUP_CODE_LENGTH,
  BackupCodeError,
  BackupError,
  checkBackupCode,
  createBackup,
  formatBackupCode,
  generateBackupCode,
  isBackupFile,
  normalizeBackupCode,
  readBackup,
} from "./backup";
import { utf8Decode, utf8Encode } from "./encoding";
import { BACKUP_TYP, type Entry } from "./entries";

const ENTRIES: Entry[] = [
  {
    id: "a",
    params: {
      type: "totp", issuer: "Example", account: "alice", secret: utf8Encode("12345678901234567890"),
      algorithm: "SHA1", digits: 6, period: 30, counter: 0,
    },
  },
  {
    id: "b",
    params: {
      type: "hotp", issuer: "", account: "bob", secret: utf8Encode("abcdefghijklmnopqrstuvwxyz"),
      algorithm: "SHA256", digits: 8, period: 30, counter: 7,
    },
  },
];

describe("backup codes", () => {
  it("are 28 base32 characters with a valid checksum", async () => {
    for (let i = 0; i < 20; i++) {
      const code = await generateBackupCode();
      expect(code).toMatch(/^[A-Z2-7]{28}$/);
      expect(code).toHaveLength(BACKUP_CODE_LENGTH);
      await expect(checkBackupCode(code)).resolves.toBe(code);
    }
  });

  it("are formatted in groups of four", () => {
    expect(formatBackupCode("ABCDEFGHIJKLMNOPQRSTUVWXYZ23")).toBe("ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23");
  });

  it("accept user formatting and look-alike digits", async () => {
    const code = await generateBackupCode();
    const typed = formatBackupCode(code).toLowerCase().replace(/o/g, "0").replace(/i/g, "1").replace(/b/g, "8");
    expect(normalizeBackupCode(typed)).toBe(code);
    await expect(checkBackupCode(typed)).resolves.toBe(code);
  });

  it("detect a typo through the checksum", async () => {
    const code = await generateBackupCode();
    const typo = (code[0] === "A" ? "C" : "A") + code.slice(1);
    await expect(checkBackupCode(typo)).rejects.toThrow(BackupCodeError);
    await expect(checkBackupCode(code.slice(1))).rejects.toThrow(BackupCodeError);
  });
});

describe("backup files", () => {
  it("round-trip without the internal ids", async () => {
    const code = await generateBackupCode();
    const file = await createBackup(ENTRIES, code);
    expect(isBackupFile(file)).toBe(true);
    const restored = await readBackup(file, formatBackupCode(code));
    expect(restored.map((e) => e.params)).toEqual(ENTRIES.map((e) => e.params));
    expect(restored.map((e) => e.id)).not.toContain("a");
  });

  it("can be decrypted by a standard JOSE library", async () => {
    const code = await generateBackupCode();
    const file = await createBackup(ENTRIES, code);
    const { plaintext, protectedHeader } = await jose.generalDecrypt(JSON.parse(file), utf8Encode(code), {
      keyManagementAlgorithms: ["PBES2-HS512+A256KW"],
    });
    expect(protectedHeader?.typ).toBe(BACKUP_TYP);
    const payload = JSON.parse(utf8Decode(plaintext));
    expect(payload.entries[0].uri).toBe(
      "otpauth://totp/Example:alice?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Example&algorithm=SHA1&digits=6&period=30",
    );
  });

  it("reject a wrong code", async () => {
    const file = await createBackup(ENTRIES, await generateBackupCode());
    await expect(readBackup(file, await generateBackupCode())).rejects.toThrow(BackupCodeError);
  });

  it("reject files that are not backups", async () => {
    expect(isBackupFile("{}")).toBe(false);
    expect(isBackupFile("not json")).toBe(false);
    await expect(readBackup("not json", await generateBackupCode())).rejects.toThrow(BackupError);
  });
});
