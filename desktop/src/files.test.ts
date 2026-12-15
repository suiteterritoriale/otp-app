import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DesktopFailure } from "./errors";
import { vaultFile, writeFileAtomic } from "./files";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lst-files-"));
  dirs.push(dir);
  return dir;
}

describe("writeFileAtomic", () => {
  it("replaces the file, readable by the user only, without leftovers", async () => {
    const dir = tempDir();
    const file = join(dir, "vault.json");
    await writeFileAtomic(file, "first");
    await writeFileAtomic(file, "second");
    expect(readFileSync(file, "utf8")).toBe("second");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["vault.json"]);
  });
});

describe("vaultFile", () => {
  it("reads null before the first write", async () => {
    expect(await vaultFile(join(tempDir(), "vault.json")).read()).toBeNull();
  });

  it("writes when the stored vault is the one read", async () => {
    const vault = vaultFile(join(tempDir(), "vault.json"));
    await vault.write("v1", null);
    await vault.write("v2", "v1");
    expect(await vault.read()).toBe("v2");
  });

  it("refuses to overwrite a vault changed since it was read", async () => {
    const file = join(tempDir(), "vault.json");
    const vault = vaultFile(file);
    await vault.write("v1", null);
    await expect(vault.write("v2", null)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(vault.write("v2", "v0")).rejects.toBeInstanceOf(DesktopFailure);
    expect(readFileSync(file, "utf8")).toBe("v1");
  });

  it("runs concurrent writes one after the other", async () => {
    const vault = vaultFile(join(tempDir(), "vault.json"));
    const results = await Promise.allSettled([vault.write("a", null), vault.write("b", null)]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(await vault.read()).toBe("a");
  });

  it("keeps working after a failed write", async () => {
    const vault = vaultFile(join(tempDir(), "vault.json"));
    await expect(vault.write("x", "not stored")).rejects.toMatchObject({ code: "CONFLICT" });
    await vault.write("v1", null);
    expect(await vault.read()).toBe("v1");
  });

  it("deletes the vault", async () => {
    const vault = vaultFile(join(tempDir(), "vault.json"));
    await vault.write("v1", null);
    await vault.delete();
    expect(await vault.read()).toBeNull();
    await vault.delete();
  });
});
