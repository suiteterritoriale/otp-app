// Files in the app data directory: the vault and the keyring-protected key.

import { randomBytes } from "node:crypto";
import { open, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { DesktopFailure } from "./errors.js";

/**
 * Writes through a temporary file renamed over the target, so a crash leaves
 * either the old or the new content. Readable by the user only.
 */
export async function writeFileAtomic(file: string, content: string): Promise<void> {
  const temporary = join(dirname(file), `.${basename(file)}.${randomBytes(6).toString("hex")}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function readOrNull(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The vault file, with operations run one at a time. */
export function vaultFile(file: string) {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(action: () => Promise<T>): Promise<T> => {
    const result = queue.then(action);
    queue = result.catch(() => undefined);
    return result;
  };

  return {
    read: () => serial(() => readOrNull(file)),

    /** Throws CONFLICT when the stored vault is no longer `previous`. */
    write: (data: string, previous: string | null) =>
      serial(async () => {
        if ((await readOrNull(file)) !== previous) {
          throw new DesktopFailure("The vault changed since it was read", "CONFLICT");
        }
        await writeFileAtomic(file, data);
      }),

    delete: () => serial(() => rm(file, { force: true })),
  };
}
