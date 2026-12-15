// Maps app://lst-auth/... URLs to files of the web build (dist/).

import { extname, resolve, sep } from "node:path";

export const SCHEME = "app";
export const HOST = "lst-auth";
export const ORIGIN = `${SCHEME}://${HOST}`;

// Only the file types the build produces. Anything else is not served.
const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};

/** Whether `url` belongs to the app (same origin). */
export function isAppUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === `${SCHEME}:` && parsed.host === HOST;
  } catch {
    return false;
  }
}

/**
 * Returns the file and content type for `url`, or null when it must not be
 * served (other host, path outside `root`, unknown type).
 */
export function resolveRendererFile(root: string, url: string): { path: string; type: string } | null {
  if (!isAppUrl(url)) return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url).pathname);
  } catch {
    return null;
  }
  // A decoded backslash is a separator on Windows only: refuse it everywhere.
  if (pathname.includes("\0") || pathname.includes("\\")) return null;
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const base = resolve(root);
  const path = resolve(base, relative);
  if (!path.startsWith(base + sep)) return null;
  const type = MIME_TYPES[extname(path).toLowerCase()];
  return type ? { path, type } : null;
}
