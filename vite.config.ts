import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// The app makes no network request: everything is served from its own origin.
// 'wasm-unsafe-eval' is required to instantiate the QR code WebAssembly module.
// Only injected in production builds, the dev server relies on inline scripts.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'self' blob:",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join("; ");

function contentSecurityPolicy(): Plugin {
  return {
    name: "content-security-policy",
    apply: "build",
    transformIndexHtml: () => [
      {
        tag: "meta",
        attrs: { "http-equiv": "Content-Security-Policy", content: CONTENT_SECURITY_POLICY },
        injectTo: "head-prepend",
      },
    ],
  };
}

// Links to the publisher's own documents (see .env.example). The settings show
// no link for an empty one.
function publisherUrl(name: string): string {
  const url = process.env[name] ?? "";
  if (url && !(URL.canParse(url) && new URL(url).protocol === "https:")) {
    throw new Error(`${name} is not a valid https URL: ${url}`);
  }
  return url;
}

export default defineConfig({
  plugins: [react(), contentSecurityPolicy()],
  define: {
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? "dev"),
    __PRIVACY_POLICY_URL__: JSON.stringify(publisherUrl("PRIVACY_POLICY_URL")),
    __LEGAL_NOTICE_URL__: JSON.stringify(publisherUrl("LEGAL_NOTICE_URL")),
  },
  server: {
    port: 8950,
    host: true,
  },
  build: {
    target: ["es2022", "chrome109", "safari16"],
    sourcemap: false,
    // Keep every asset as a file: inlined data: URIs would bypass review of the
    // bundle contents and are not needed offline.
    assetsInlineLimit: 0,
  },
});
