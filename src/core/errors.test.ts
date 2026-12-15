import { describe, expect, it } from "vitest";
import { rethrowUnless } from "./errors";

class FirstError extends Error {}
class SecondError extends Error {}

describe("rethrowUnless", () => {
  it("returns for any of the expected types", () => {
    expect(() => rethrowUnless(new FirstError(), FirstError, SecondError)).not.toThrow();
    expect(() => rethrowUnless(new SecondError(), FirstError, SecondError)).not.toThrow();
  });

  it("rethrows anything else unchanged", () => {
    const bug = new TypeError("bug");
    expect(() => rethrowUnless(bug, FirstError)).toThrow(bug);
    expect(() => rethrowUnless("not even an error", FirstError)).toThrow("not even an error");
  });
});
