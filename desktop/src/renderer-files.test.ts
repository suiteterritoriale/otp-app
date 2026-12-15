import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isAppUrl, resolveRendererFile } from "./renderer-files";

const ROOT = resolve("/opt/lst-auth/renderer");

describe("resolveRendererFile", () => {
  it("serves index.html for the root", () => {
    expect(resolveRendererFile(ROOT, "app://lst-auth/")).toEqual({
      path: join(ROOT, "index.html"),
      type: "text/html; charset=utf-8",
    });
  });

  it.each([
    ["app://lst-auth/assets/index-abc.js", "assets/index-abc.js", "text/javascript; charset=utf-8"],
    ["app://lst-auth/assets/zxing_full-1.wasm", "assets/zxing_full-1.wasm", "application/wasm"],
    ["app://lst-auth/favicon.svg?x=1#top", "favicon.svg", "image/svg+xml"],
    ["app://lst-auth/assets/Marianne%20Bold.woff2", "assets/Marianne Bold.woff2", "font/woff2"],
  ])("serves %s", (url, file, type) => {
    expect(resolveRendererFile(ROOT, url)).toEqual({ path: join(ROOT, file), type });
  });

  it.each([
    ["another host", "app://evil/index.html"],
    ["another scheme", "file:///opt/lst-auth/renderer/index.html"],
    ["an encoded separator", "app://lst-auth/assets%2f..%2f..%2fmain.js"],
    ["an encoded backslash", "app://lst-auth/..%5cmain.js"],
    ["a malformed escape", "app://lst-auth/%E0%A4%A.js"],
    ["a null byte", "app://lst-auth/index.html%00.js"],
    ["an unknown file type", "app://lst-auth/main.mjs"],
    ["a file without extension", "app://lst-auth/LICENSE"],
  ])("refuses %s", (_name, url) => {
    expect(resolveRendererFile(ROOT, url)).toBeNull();
  });

  // The URL parser resolves dot segments, encoded or not, before decoding.
  it.each([
    ["app://lst-auth/%2e%2e/main.js", "main.js"],
    ["app://lst-auth/../../main.js", "main.js"],
    ["app://lst-auth/%2e", "index.html"],
  ])("keeps %s inside the renderer directory", (url, file) => {
    expect(resolveRendererFile(ROOT, url)?.path).toBe(join(ROOT, file));
  });
});

describe("isAppUrl", () => {
  it.each([
    ["app://lst-auth/index.html", true],
    ["app://lst-auth", true],
    ["app://lst-auth.evil/", false],
    ["app://evil/lst-auth", false],
    ["https://lst-auth/", false],
    ["not a url", false],
  ])("%s: %s", (url, expected) => {
    expect(isAppUrl(url)).toBe(expected);
  });
});
