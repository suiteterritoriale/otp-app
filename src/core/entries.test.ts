import { describe, expect, it } from "vitest";
import { utf8Encode } from "./encoding";
import { MAX_ENTRIES, mergeEntries, parsePayload, PayloadError, serializePayload, VAULT_TYP, type Entry } from "./entries";
import type { OtpParams } from "./otp";

const URI = "otpauth://totp/A:b?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const payload = (patch: object) => JSON.stringify({ format: VAULT_TYP, version: 1, entries: [], ...patch });

describe("parsePayload", () => {
  it("round-trips entries with their ids", () => {
    const entries: Entry[] = [
      {
        id: "11111111-2222-3333-4444-555555555555",
        params: {
          type: "totp", issuer: "A", account: "b", secret: utf8Encode("12345678901234567890"),
          algorithm: "SHA1", digits: 6, period: 30, counter: 0,
        },
      },
    ];
    expect(parsePayload(VAULT_TYP, serializePayload(VAULT_TYP, entries, true))).toEqual(entries);
  });

  it("assigns ids to entries without one and ignores unknown members", () => {
    const [entry] = parsePayload(VAULT_TYP, payload({ entries: [{ uri: URI, note: "future field" }], extra: 1 }));
    expect(entry.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.each([
    ["invalid JSON", "{"],
    ["null", "null"],
    ["a number", "42"],
    ["another format", payload({ format: "other" })],
    ["another version", payload({ version: 2 })],
    ["entries not an array", payload({ entries: {} })],
    ["too many entries", payload({ entries: new Array(MAX_ENTRIES + 1).fill({ uri: URI }) })],
    ["a null entry", payload({ entries: [null] })],
    ["an entry without URI", payload({ entries: [{ id: "a" }] })],
    ["an id with invalid characters", payload({ entries: [{ id: "a/b", uri: URI }] })],
    ["a non-string id", payload({ entries: [{ id: 1, uri: URI }] })],
    ["duplicate ids", payload({ entries: [{ id: "a", uri: URI }, { id: "a", uri: URI }] })],
  ])("rejects %s", (_name, json) => {
    expect(() => parsePayload(VAULT_TYP, json)).toThrow(PayloadError);
  });
});

describe("mergeEntries", () => {
  const params = (patch: Partial<OtpParams> = {}): OtpParams => ({
    type: "totp", issuer: "A", account: "b", secret: utf8Encode("12345678901234567890"),
    algorithm: "SHA1", digits: 6, period: 30, counter: 0, ...patch,
  });
  const existing: Entry[] = [{ id: "x", params: params() }];

  it("adds new accounts, and duplicates within the import once", () => {
    const result = mergeEntries(existing, [params({ account: "c" }), params({ account: "c" })]);
    expect(result).toMatchObject({ added: 1, updated: 0, unchanged: 1 });
    expect(result.entries).toHaveLength(2);
  });

  it("leaves an identical account alone", () => {
    expect(mergeEntries(existing, [params()])).toMatchObject({ added: 0, updated: 0, unchanged: 1, entries: existing });
  });

  it("updates the settings of the same account, keeping its id", () => {
    const result = mergeEntries(existing, [params({ digits: 8 })]);
    expect(result).toMatchObject({ added: 0, updated: 1 });
    expect(result.entries).toEqual([{ id: "x", params: params({ digits: 8 }) }]);
  });

  it("treats another secret, service or name as another account", () => {
    const result = mergeEntries(existing, [
      params({ secret: utf8Encode("another secret") }),
      params({ issuer: "Other" }),
      params({ account: "other" }),
    ]);
    expect(result).toMatchObject({ added: 3, updated: 0 });
  });

  it("never moves an HOTP counter back", () => {
    const hotp: Entry[] = [{ id: "x", params: params({ type: "hotp", counter: 5 }) }];
    expect(mergeEntries(hotp, [params({ type: "hotp", counter: 0 })])).toMatchObject({ unchanged: 1, entries: hotp });
    const forward = mergeEntries(hotp, [params({ type: "hotp", counter: 9 })]);
    expect(forward.entries[0].params.counter).toBe(9);
    const switched = mergeEntries(hotp, [params({ type: "hotp", counter: 0, digits: 8 })]);
    expect(switched.entries[0].params).toMatchObject({ counter: 5, digits: 8 });
  });

  it("updates a TOTP account into Steam Guard and back", () => {
    const steam = mergeEntries(existing, [params({ steam: true, digits: 5 })]);
    expect(steam).toMatchObject({ updated: 1 });
    expect(mergeEntries(steam.entries, [params()])).toMatchObject({ updated: 1 });
  });
});

describe("serializePayload", () => {
  it("refuses more entries than parsePayload accepts", () => {
    const [entry] = parsePayload(VAULT_TYP, payload({ entries: [{ uri: URI }] }));
    const entries = Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => ({ ...entry, id: String(i) }));
    expect(() => serializePayload(VAULT_TYP, entries, true)).toThrow(PayloadError);
    expect(() => serializePayload(VAULT_TYP, entries.slice(1), true)).not.toThrow();
  });
});
