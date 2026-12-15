// Labels that the parser used to accept but that could not be stored and read
// back: one such account made the whole vault unreadable.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createBackup, generateBackupCode, readBackup } from "./backup";
import { base64Encode, utf8Encode } from "./encoding";
import { parsePayload, serializePayload, VAULT_TYP } from "./entries";
import { MAX_MIGRATION_URI_LENGTH } from "./google-migration";
import { ProtobufWriter } from "./protobuf";
import { parseImportText } from "./import-text";
import { a256kwUnwrap, a256kwWrapper } from "./jwe";
import { OtpParamsError, validateOtpParams, type OtpParams } from "./otp";
import { OtpAuthUriError, parseOtpAuthUri, serializeOtpAuthUri } from "./otpauth";
import { VaultSession } from "./vault";

// 3 UTF-8 bytes each, 9 characters once percent-encoded.
const WIDE = "€".repeat(256);

const params = (patch: Partial<OtpParams> = {}): OtpParams => ({
  type: "totp", issuer: "Example", account: "alice", secret: utf8Encode("12345678901234567890"),
  algorithm: "SHA1", digits: 6, period: 30, counter: 0, ...patch,
});

describe("label length", () => {
  it("rejects a short URI whose labels would not fit once stored", () => {
    const uri = `otpauth://totp/x:alice?secret=JBSWY3DPEHPK3PXP&issuer=${WIDE}`;
    expect(uri.length).toBeLessThan(4096);
    expect(() => parseOtpAuthUri(uri)).toThrow(OtpAuthUriError);
  });

  it("counts UTF-8 bytes, not characters", () => {
    expect(() => validateOtpParams(params({ issuer: "€".repeat(85) }))).not.toThrow();
    expect(() => validateOtpParams(params({ issuer: "€".repeat(86) }))).toThrow(OtpParamsError);
    expect(() => validateOtpParams(params({ account: "a".repeat(257) }))).toThrow(OtpParamsError);
  });

  it("refuses the same labels from a Google Authenticator transfer", () => {
    // Written by hand: buildMigrationUris refuses such labels too.
    const otp = new ProtobufWriter()
      .writeBytes(1, utf8Encode("12345678901234567890"))
      .writeBytes(2, utf8Encode("alice"))
      .writeBytes(3, utf8Encode(WIDE))
      .writeVarint(6, 2)
      .finish();
    const uri = `otpauth-migration://offline?data=${encodeURIComponent(base64Encode(new ProtobufWriter().writeBytes(1, otp).finish()))}`;
    expect(uri.length).toBeLessThan(MAX_MIGRATION_URI_LENGTH);
    expect(parseImportText(uri)).toMatchObject({ entries: [], invalid: 1 });
  });

  it("keeps the longest accepted labels readable in a vault and a backup", async () => {
    const longest = params({ issuer: "€".repeat(85), account: "€".repeat(85), secret: new Uint8Array(128).fill(7) });
    const key = await crypto.subtle.generateKey({ name: "AES-KW", length: 256 }, false, ["wrapKey", "unwrapKey"]);
    const { session } = await VaultSession.create([a256kwWrapper(key, { kid: "k" })]);
    const serialized = await session.update((entries) => [...entries, { id: "a", params: longest }]);
    const reopened = await VaultSession.unlock(serialized, (recipients) => a256kwUnwrap(recipients[0], key));
    expect(reopened.accounts[0].issuer).toBe(longest.issuer);

    const code = await generateBackupCode();
    await expect(readBackup(await createBackup([{ id: "a", params: longest }], code), code)).resolves.toHaveLength(1);
  });
});

describe("label characters", () => {
  it.each([
    ["a right-to-left override", "%E2%80%AEbuhtiG"],
    ["a line feed", "GitHub%0Aevil"],
    ["a first strong isolate", "Git%E2%81%A8Hub"],
  ])("rejects %s", (_name, issuer) => {
    expect(() => parseOtpAuthUri(`otpauth://totp/${issuer}:alice?secret=JBSWY3DPEHPK3PXP`)).toThrow(OtpAuthUriError);
  });

  it("rejects a lone surrogate, which cannot be percent-encoded", () => {
    expect(() => parseOtpAuthUri("otpauth://totp/Example:ali\uD800ce?secret=JBSWY3DPEHPK3PXP")).toThrow(
      OtpAuthUriError,
    );
    expect(() => validateOtpParams(params({ account: "\uDC00" }))).toThrow(OtpParamsError);
  });

  it("keeps emoji and accented letters", () => {
    const parsed = parseOtpAuthUri(`otpauth://totp/${encodeURIComponent("Mairie 👩‍💻")}:${encodeURIComponent("élodie")}?secret=JBSWY3DPEHPK3PXP`);
    expect(parsed).toMatchObject({ issuer: "Mairie 👩‍💻", account: "élodie" });
    expect(parseOtpAuthUri(serializeOtpAuthUri(parsed))).toMatchObject({ issuer: "Mairie 👩‍💻" });
  });
});

describe("stored accounts", () => {
  // Any Unicode, including surrogate halves, controls and very long labels.
  const label = fc.oneof(
    fc.string({ unit: "binary", maxLength: 300 }),
    fc.string({ unit: fc.constantFrom("€", "👩‍💻", "a", ":", "\u{202E}", "\u{D800}"), maxLength: 300 }),
  );

  it("every account that passes validation is written and read back unchanged", () => {
    fc.assert(
      fc.property(label, label, fc.uint8Array({ minLength: 1, maxLength: 128 }), (issuer, account, secret) => {
        const entry = { id: "a", params: params({ issuer: issuer.trim(), account: account.trim(), secret }) };
        try {
          validateOtpParams(entry.params);
        } catch (error) {
          expect(error).toBeInstanceOf(OtpParamsError);
          return;
        }
        let json: string;
        try {
          json = serializePayload(VAULT_TYP, [entry], true);
        } catch (error) {
          // Refused before anything is stored: colons in labels.
          expect(error).toBeInstanceOf(OtpAuthUriError);
          return;
        }
        expect(parsePayload(VAULT_TYP, json)).toEqual([entry]);
      }),
      { numRuns: 3000 },
    );
  });
});
