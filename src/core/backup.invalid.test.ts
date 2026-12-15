import { describe, expect, it } from "vitest";
import {
  BACKUP_MAX_FILE_BYTES,
  BackupError,
  createBackup,
  formatBackupCode,
  generateBackupCode,
  readBackup,
} from "./backup";
import { randomBytes, utf8Encode } from "./encoding";
import { BACKUP_TYP, VAULT_TYP } from "./entries";
import { a256kwWrapper, encryptJwe } from "./jwe";

async function kwKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", randomBytes(32), "AES-KW", false, ["wrapKey", "unwrapKey"]);
}

describe("backup edge cases", () => {
  it("formats an empty code as empty", () => {
    expect(formatBackupCode("")).toBe("");
  });

  it("refuses an oversized file before parsing it", async () => {
    const code = await generateBackupCode();
    await expect(readBackup(" ".repeat(BACKUP_MAX_FILE_BYTES + 1), code)).rejects.toThrow("File too large");
  });

  it("refuses a vault passed as a backup", async () => {
    const { jwe } = await encryptJwe({ enc: "A256GCM", typ: VAULT_TYP }, [a256kwWrapper(await kwKey())], utf8Encode("{}"));
    await expect(readBackup(JSON.stringify(jwe), await generateBackupCode())).rejects.toThrow("Not a backup file");
  });

  it("refuses a backup that has no password recipient", async () => {
    const { jwe } = await encryptJwe({ enc: "A256GCM", typ: BACKUP_TYP }, [a256kwWrapper(await kwKey())], utf8Encode("{}"));
    await expect(readBackup(JSON.stringify(jwe), await generateBackupCode())).rejects.toThrow(BackupError);
  });

  it("refuses a malformed backup code when creating", async () => {
    await expect(createBackup([], "too-short")).rejects.toThrow(BackupError);
  });
});
