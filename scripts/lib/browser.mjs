// Shared by scripts/screenshots.mjs and scripts/e2e.mjs: serve the web build,
// drive a headless Chrome or Chromium over the DevTools protocol. No
// dependency (Node 22+ for the built-in WebSocket). CHROME_PATH overrides the
// browser binary.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/chromium",
    "/usr/lib/chromium/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ];
  const found = candidates.find((path) => path && existsSync(path));
  if (!found) throw new Error("Chrome or Chromium not found, set CHROME_PATH");
  return found;
}

export async function waitForHttp(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await wait(250);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

const CONTENT_TYPES = {
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/**
 * Serves dist/. Not `vite preview`: node_modules is installed in the Linux
 * container and holds no native binding for a macOS host. The app uses hash
 * routing, so unknown paths are 404.
 */
async function serveDist(port) {
  const root = resolve("dist");
  if (!existsSync(join(root, "index.html"))) throw new Error("dist/ is missing, run make build");
  const server = createServer(async (request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
      const file = join(root, path === "/" ? "index.html" : path);
      if (!file.startsWith(root + sep)) throw new Error("Outside of dist/");
      const body = await readFile(file);
      response.writeHead(200, { "Content-Type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream" });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", done);
  });
  return server;
}

/**
 * Builds (unless `build` is false) and serves dist/, or uses `url` when given.
 * localhost, not 127.0.0.1: a secure context with a stable origin, needed by
 * WebAuthn.
 */
export async function startApp({ url, build = true, port = 8960 } = {}) {
  if (url) return { baseUrl: url.replace(/\/$/, ""), stop() {} };
  if (build) {
    const result = spawnSync("npm", ["run", "build"], { stdio: "inherit" });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
  const server = await serveDist(port);
  return {
    baseUrl: `http://localhost:${port}`,
    stop() {
      server.close();
      server.closeAllConnections();
    },
  };
}

// ---- Minimal DevTools protocol client (flattened sessions) -----------------

export class Cdp {
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    return new Cdp(ws);
  }

  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      const handler = message.id && this.pending.get(message.id);
      if (!handler) return;
      this.pending.delete(message.id);
      if (message.error) handler.reject(new Error(`${handler.method}: ${message.error.message}`));
      else handler.resolve(message.result);
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  close() {
    this.ws.close();
  }
}

/** Starts a headless browser with a throwaway profile in `lang`. */
export async function launchBrowser(lang = "en") {
  const userDataDir = mkdtempSync(join(tmpdir(), "lst-auth-browser-"));
  const port = 9400 + Math.floor(Math.random() * 500);
  const browser = spawn(
    findChrome(),
    [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      `--lang=${lang}`,
      `--accept-lang=${lang}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--force-color-profile=srgb",
      // GitHub Actions runners have no user namespaces for the sandbox.
      ...(process.env.CI ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const close = async () => {
    browser.kill();
    await wait(300);
    rmSync(userDataDir, { recursive: true, force: true });
  };
  try {
    await waitForHttp(`http://127.0.0.1:${port}/json/version`);
    const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    return { cdp: await Cdp.connect(webSocketDebuggerUrl), close };
  } catch (error) {
    await close();
    throw error;
  }
}

// Helpers injected in the page. They only use test ids and class names, so the
// same steps work in every language.
const PAGE_HELPERS = `
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function until(selector, timeout = 5000) {
    const end = performance.now() + timeout;
    while (performance.now() < end) {
      const element = document.querySelector(selector);
      if (element) return element;
      await wait(50);
    }
    throw new Error("Not found: " + selector);
  }
  function setValue(element, value) {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }
  async function idb(key) {
    const db = await new Promise((res) => { const r = indexedDB.open("totp-app"); r.onsuccess = () => res(r.result); });
    return new Promise((res) => { const q = db.transaction("kv").objectStore("kv").get(key); q.onsuccess = () => res(q.result); });
  }
`;

/** Wraps page code with the helpers above; it may `return` a value. */
export function step(body) {
  return `(async () => { ${PAGE_HELPERS} ${body} })()`;
}

export const VIRTUAL_AUTHENTICATOR = {
  protocol: "ctap2",
  ctap2Version: "ctap2_1",
  transport: "internal",
  hasResidentKey: true,
  hasUserVerification: true,
  isUserVerified: true,
  hasPrf: true,
  automaticPresenceSimulation: true,
};

/**
 * A page in its own browser context (fresh storage), or in `browserContextId`
 * to share storage with another page (a second tab), with a virtual passkey
 * authenticator. `frozenTime` (ms) fixes Date for reproducible output.
 */
export async function openPage(
  cdp,
  { width = 390, height = 844, scale = 2, mobile = true, frozenTime, userVerified = true, browserContextId: shared } = {},
) {
  const browserContextId =
    shared ?? (await cdp.send("Target.createBrowserContext", { disposeOnDetach: true })).browserContextId;
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile });
  await send("Emulation.setTouchEmulationEnabled", { enabled: mobile });
  await send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: "light" },
      { name: "prefers-reduced-motion", value: "reduce" },
    ],
  });
  await send("WebAuthn.enable");
  let { authenticatorId } = await send("WebAuthn.addVirtualAuthenticator", {
    options: { ...VIRTUAL_AUTHENTICATOR, isUserVerified: userVerified },
  });
  if (frozenTime !== undefined) {
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        const fixed = ${frozenTime};
        class FrozenDate extends Date {
          constructor(...a) { if (a.length === 0) super(fixed); else super(...a); }
          static now() { return fixed; }
        }
        globalThis.Date = FrozenDate;
      })();`,
    });
  }

  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) {
      throw new Error(`Page script failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    }
    return result.result.value;
  }

  /**
   * Full page load: a hash-only change would keep the in-memory state, so a
   * changing query string makes every navigation a new document. With
   * `unlock`, a locked vault is unlocked with the virtual passkey.
   */
  let loads = 0;
  async function navigate(url, { unlock = true } = {}) {
    const target = new URL(url);
    target.searchParams.set("load", String(++loads));
    await send("Page.navigate", { url: target.toString() });
    await wait(1500);
    if (!unlock) return;
    await evaluate(
      step(`
        const button = document.querySelector('[data-testid="unlock"]');
        if (button) {
          button.click();
          while (document.querySelector('[data-testid="unlock"]')) await wait(50);
          await wait(300);
        }
      `),
    );
  }

  /** Replaces the authenticator, e.g. to simulate a user who now verifies. */
  async function replaceAuthenticator(options) {
    await send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
    ({ authenticatorId } = await send("WebAuthn.addVirtualAuthenticator", {
      options: { ...VIRTUAL_AUTHENTICATOR, ...options },
    }));
  }

  async function capture(path, format = "png") {
    // Let fonts, transitions and the QR code wasm settle.
    await evaluate("document.fonts.ready.then(() => true)");
    await wait(600);
    const { data } = await send("Page.captureScreenshot", {
      format,
      ...(format === "jpeg" ? { quality: 92 } : {}),
      captureBeyondViewport: false,
    });
    writeFileSync(path, Buffer.from(data, "base64"));
  }

  return { browserContextId, send, evaluate, run: (body) => evaluate(step(body)), navigate, replaceAuthenticator, capture };
}
