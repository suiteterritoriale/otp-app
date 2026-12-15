import { describe, expect, it } from "vitest";
import { DesktopFailure } from "./errors";
import * as validate from "./validate";

describe("IPC validation", () => {
  it("accepts the two slots only", () => {
    expect(validate.slot("device")).toBe("device");
    expect(validate.slot("browser")).toBe("browser");
    for (const value of ["passkey", "", null, 1, { toString: () => "device" }]) {
      expect(() => validate.slot(value)).toThrow(DesktopFailure);
    }
  });

  it("bounds text length and type", () => {
    expect(validate.text("abc", 3)).toBe("abc");
    expect(() => validate.text("abcd", 3)).toThrow(DesktopFailure);
    expect(() => validate.text(123, 3)).toThrow(DesktopFailure);
    expect(validate.nullableText(null, 3)).toBeNull();
    expect(() => validate.nullableText(undefined, 3)).toThrow(DesktopFailure);
  });

  it("accepts a wrapped key with three short strings", () => {
    const wrapped = { iv: "a", tag: "b", encryptedKey: "c" };
    expect(validate.wrappedKey({ ...wrapped, extra: "ignored" })).toEqual(wrapped);
    expect(() => validate.wrappedKey(null)).toThrow(DesktopFailure);
    expect(() => validate.wrappedKey({ ...wrapped, tag: 1 })).toThrow(DesktopFailure);
    expect(() => validate.wrappedKey({ ...wrapped, iv: "x".repeat(65) })).toThrow(DesktopFailure);
  });

  it("accepts clipboard delays from 1 to 600 whole seconds", () => {
    expect(validate.seconds(30)).toBe(30);
    for (const value of [0, 601, 1.5, Number.NaN, "30"]) {
      expect(() => validate.seconds(value)).toThrow(DesktopFailure);
    }
  });

  it("accepts plain file names only", () => {
    expect(validate.filename("lst-auth-2026-12-15.totp-backup.json")).toBe("lst-auth-2026-12-15.totp-backup.json");
    for (const value of ["", ".", "..", "../x", "a/b", "a\\b", "C:x", "a\nb", "x".repeat(256), 1]) {
      expect(() => validate.filename(value)).toThrow(DesktopFailure);
    }
  });
});
