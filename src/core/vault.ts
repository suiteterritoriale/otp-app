// The on-device vault: a JWE whose recipients are the unlock slots
// (platform key store, passkey...). See docs/vault-format.md.
//
// While unlocked, the session keeps:
//   - the CEK as a non-extractable CryptoKey,
//   - every account's metadata and a non-extractable HMAC key per account.
// Raw secrets are only materialized while decrypting or re-encrypting the
// vault, then dropped.

import { utf8Decode, utf8Encode } from "./encoding";
import { parsePayload, serializePayload, VAULT_TYP, type Entry } from "./entries";
import {
  decryptContent,
  encryptContent,
  encryptJwe,
  parseJwe,
  type JweGeneral,
  type JweHeader,
  type JweRecipient,
  type RecipientWrapper,
} from "./jwe";
import { importOtpKey, type OtpParams } from "./otp";

export class VaultError extends Error {}

const PROTECTED_HEADER: JweHeader = { enc: "A256GCM", typ: VAULT_TYP };

/** Account metadata exposed to the UI, without the secret. */
export interface AccountView {
  id: string;
  type: OtpParams["type"];
  issuer: string;
  account: string;
  algorithm: OtpParams["algorithm"];
  digits: number;
  period: number;
  counter: number;
  steam?: boolean;
}

export interface UnlockedAccount extends AccountView {
  key: CryptoKey;
}

/** Turns a recipient back into the CEK, typically by asking the key store. */
export type RecipientUnwrapper = (recipients: JweRecipient[]) => Promise<CryptoKey>;

function toView(entry: Entry): AccountView {
  const { secret: _secret, ...rest } = entry.params;
  return { id: entry.id, ...rest };
}

async function unlockEntries(entries: Entry[]): Promise<UnlockedAccount[]> {
  return Promise.all(
    entries.map(async (entry) => ({
      ...toView(entry),
      key: await importOtpKey(entry.params.secret, entry.params.algorithm),
    })),
  );
}

export function parseVault(text: string): { jwe: JweGeneral; recipients: JweRecipient[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new VaultError("Corrupted vault");
  }
  const { jwe, protectedHeader, recipients } = parseJwe(parsed);
  if (protectedHeader.typ !== VAULT_TYP) throw new VaultError("Not a vault");
  return { jwe, recipients };
}

export class VaultSession {
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private jwe: JweGeneral,
    private readonly cek: CryptoKey,
    private unlocked: UnlockedAccount[],
  ) {}

  /** Creates a new vault holding `entries`, wrapped for every given slot. */
  static async create(
    wrappers: RecipientWrapper[],
    entries: Entry[] = [],
  ): Promise<{ session: VaultSession; serialized: string }> {
    if (wrappers.length === 0) throw new VaultError("At least one unlock slot is required");
    const { jwe, cek } = await encryptJwe(
      PROTECTED_HEADER,
      wrappers,
      utf8Encode(serializePayload(VAULT_TYP, entries, true)),
    );
    const session = new VaultSession(jwe, cek, await unlockEntries(entries));
    return { session, serialized: JSON.stringify(jwe) };
  }

  static async unlock(serialized: string, unwrap: RecipientUnwrapper): Promise<VaultSession> {
    const { jwe, recipients } = parseVault(serialized);
    const cek = await unwrap(recipients);
    const entries = parsePayload(VAULT_TYP, utf8Decode(await decryptContent(jwe, cek)));
    return new VaultSession(jwe, cek, await unlockEntries(entries));
  }

  get accounts(): readonly UnlockedAccount[] {
    return this.unlocked;
  }

  /** Decrypts the full entries, secrets included, for export. */
  async readEntries(): Promise<Entry[]> {
    return parsePayload(VAULT_TYP, utf8Decode(await decryptContent(this.jwe, this.cek)));
  }

  /**
   * Applies `change` to the decrypted entries and re-encrypts the vault with
   * the same CEK and recipients. Returns the new serialized vault, which the
   * caller must persist.
   */
  update(change: (entries: Entry[]) => Entry[]): Promise<string> {
    // Updates run one after the other so none is lost to a concurrent one.
    const run = this.queue.then(async () => {
      const entries = change(await this.readEntries());
      const jwe = await encryptContent(
        this.cek,
        PROTECTED_HEADER,
        this.jwe.recipients,
        utf8Encode(serializePayload(VAULT_TYP, entries, true)),
      );
      this.unlocked = await unlockEntries(entries);
      this.jwe = jwe;
      return JSON.stringify(jwe);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
