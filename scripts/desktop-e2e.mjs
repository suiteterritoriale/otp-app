#!/usr/bin/env node
// End-to-end test of the desktop app: the development Electron runs the
// staged app with a throwaway data directory, driven over the DevTools
// protocol. Checks the main process guards, the vault file and a restart.
// Needs a display (xvfb-run on a Linux server). Runs in CI on Linux, where
// the protection is the keyring one (no native key store).
//
//   npm run build && node scripts/desktop-e2e.mjs
//   node scripts/desktop-e2e.mjs --no-stage   # test build/desktop/app as is

import { createHmac } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Cdp, step, wait, waitForHttp } from "./lib/browser.mjs";

const { values: args } = parseArgs({ options: { "no-stage": { type: "boolean", default: false } } });

const ROOT = resolve(import.meta.dirname, "..");
const APP = join(ROOT, "build", "desktop", "app");

function truncated(counter) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", "12345678901234567890").update(message).digest();
  const offset = mac[mac.length - 1] & 0xf;
  return mac.readUInt32BE(offset) & 0x7fffffff;
}
const referenceHotp = (counter) => String(truncated(counter) % 1e6).padStart(6, "0");
const spaced = (code) => code.split("").join(" ");

const results = [];
function check(label, ok, detail = "") {
  results.push(ok);
  process.stdout.write(`  ${ok ? "PASS" : "FAIL"} ${label}${ok || !detail ? "" : ` (${detail})`}\n`);
}

function electronBinary() {
  const install = spawnSync(process.execPath, [join(ROOT, "node_modules/electron/install.js")], { stdio: "inherit" });
  if (install.status !== 0) process.exit(1);
  return join(ROOT, "node_modules/electron/dist", readFileSync(join(ROOT, "node_modules/electron/path.txt"), "utf8"));
}

const electron = electronBinary();
if (!args["no-stage"]) {
  const stage = spawnSync(process.execPath, [join(ROOT, "scripts/desktop.mjs"), "stage"], { stdio: "inherit" });
  if (stage.status !== 0) process.exit(1);
}

const extraArgs = [
  "--lang=en",
  // GitHub Actions runners have no user namespaces for the sandbox.
  ...(process.env.CI ? ["--no-sandbox"] : []),
];

/** Starts the app and attaches to its window. */
async function launch(dataDir) {
  const port = 9600 + Math.floor(Math.random() * 300);
  const child = spawn(electron, [APP, `--remote-debugging-port=${port}`, ...extraArgs], {
    env: { ...process.env, LST_DESKTOP_DATA_DIR: dataDir },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let errors = "";
  child.stderr.on("data", (chunk) => (errors += chunk));
  const exited = new Promise((done) => child.once("exit", done));
  try {
    await waitForHttp(`http://127.0.0.1:${port}/json/version`, 20000);
  } catch (error) {
    child.kill();
    throw new Error(`Electron did not start: ${error.message}\n${errors}`, { cause: error });
  }
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const cdp = await Cdp.connect(webSocketDebuggerUrl);
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    const { targetInfos } = await cdp.send("Target.getTargets");
    page = targetInfos.find((target) => target.type === "page" && target.url.startsWith("app://lst-auth/"));
    if (!page) await wait(100);
  }
  if (!page) throw new Error("App window not found");
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
  await cdp.send("Runtime.enable", {}, sessionId);

  async function evaluate(expression) {
    const result = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
    if (result.exceptionDetails) {
      throw new Error(`Page script failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    }
    return result.result.value;
  }
  return {
    cdp,
    sessionId,
    evaluate,
    run: (body) => evaluate(step(body)),
    targets: async () => (await cdp.send("Target.getTargets")).targetInfos.filter((t) => t.type === "page"),
    async stop() {
      cdp.close();
      child.kill();
      await exited;
    },
    exited,
  };
}

const LINKS = [
  "otpauth://hotp/Counter:bob?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&counter=0",
  "otpauth://totp/Example:alice?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Example",
].join("\\n");

const dataDir = mkdtempSync(join(tmpdir(), "lst-auth-desktop-"));
let app;
try {
  process.stdout.write("isolation and network\n");
  app = await launch(dataDir);
  await app.run(`await until('[data-testid="setup-unprotected"]', 10000);`);
  const globals = await app.evaluate(
    `({ process: typeof process, require: typeof require, module: typeof module, bridge: Object.keys(window.lstDesktop ?? {}).sort().join(",") })`,
  );
  check("no Node.js in the page", globals.process === "undefined" && globals.require === "undefined" && globals.module === "undefined", JSON.stringify(globals));
  check(
    "only the desktop API is exposed",
    globals.bridge === "copySensitive,createKey,deleteKey,deleteVault,onLockRequest,os,readVault,saveFile,status,unwrapKey,wrapKey,writeVault",
    globals.bridge,
  );
  const network = await app.run(`
    const attempt = async (url) => { try { await fetch(url); return "loaded"; } catch { return "blocked"; } };
    return [await attempt("https://example.com/"), await attempt("http://127.0.0.1:9/"), await attempt("file:///etc/passwd")];
  `);
  check("network and local files blocked", network.every((r) => r === "blocked"), network.join(","));
  const own = await app.run(`return (await fetch("/index.html")).ok;`);
  check("own files served", own === true);
  // The CSP blocks the requests above; the main process must block them too.
  await app.cdp.send("Page.setBypassCSP", { enabled: true }, app.sessionId);
  await app.evaluate("location.reload(); true");
  await wait(1500);
  const withoutCsp = await app.run(`
    try { await fetch("https://example.com/", { mode: "no-cors" }); return "loaded"; } catch { return "blocked"; }
  `);
  check("network blocked by the main process, even without the CSP", withoutCsp === "blocked", withoutCsp);
  await app.cdp.send("Page.setBypassCSP", { enabled: false }, app.sessionId);
  await app.evaluate("location.reload(); true");
  await app.run(`await wait(1000); await until('[data-testid="setup-unprotected"]', 10000);`);
  const before = (await app.targets()).length;
  const opened = await app.evaluate(`window.open("https://example.com/") === null`);
  await wait(300);
  check("window.open refused", opened && (await app.targets()).length === before);
  await app.evaluate(`location.href = "https://example.com/"; true`);
  await wait(500);
  const url = await app.evaluate("location.href");
  check("navigation away refused", url.startsWith("app://lst-auth/"), url);
  const forged = await app.run(`
    const result = await window.lstDesktop.wrapKey("../../etc", "x", "r");
    return result.ok ? "accepted" : result.code;
  `);
  check("invalid IPC arguments refused", forged === "FAILED", forged);
  const status = await app.run(`return await window.lstDesktop.status();`);
  check("no device protection on Linux", process.platform !== "linux" || (status.ok && status.value.device === false), JSON.stringify(status));

  process.stdout.write("setup, accounts and vault file\n");
  await app.run(`
    (await until('[data-testid="setup-unprotected"]')).click();
    (await until('[data-testid="setup-unprotected-accept"]')).click();
    await wait(100);
    (await until('[data-testid="setup-unprotected-confirm"]')).click();
    await until('[data-testid="add-account"]', 10000);
    location.hash = "#/add/link";
    setValue(await until('[data-testid="link-input"]'), "${LINKS}");
    await wait(100);
    (await until('[data-testid="link-submit"]')).click();
    (await until('[data-testid="confirm-add"]')).click();
    await until('button.account-row', 8000);
    document.querySelectorAll('button.account-row')[0].click();
    await wait(800);
  `);
  const firstLabel = await app.run(`return document.querySelector('button.account-row').getAttribute('aria-label');`);
  check("HOTP code computed (counter 0)", firstLabel?.includes(spaced(referenceHotp(0))), firstLabel);
  const toast = await app.run(`await wait(200); return document.body.textContent.includes("Code copied");`);
  check("code copied through the main process", toast);

  const vaultPath = join(dataDir, "vault.json");
  const keyPath = join(dataDir, "keyring-key.json");
  const vault = existsSync(vaultPath) ? JSON.parse(readFileSync(vaultPath, "utf8")) : null;
  check("vault file written as JWE", vault?.recipients?.[0]?.header?.kid === "browser" && vault.recipients[0].header.alg === "A256GCMKW");
  check("vault does not contain the secret", !readFileSync(vaultPath, "utf8").includes("GEZDGNBV"));
  check("vault and key readable by the user only", (statSync(vaultPath).mode & 0o777) === 0o600 && (statSync(keyPath).mode & 0o777) === 0o600);

  process.stdout.write("single instance and restart\n");
  const second = spawn(electron, [APP, ...extraArgs], { env: { ...process.env, LST_DESKTOP_DATA_DIR: dataDir }, stdio: "ignore" });
  const secondCode = await Promise.race([new Promise((done) => second.once("exit", (code) => done(code))), wait(15000).then(() => "running")]);
  if (secondCode === "running") second.kill();
  check("a second instance exits", secondCode === 0, String(secondCode));

  await app.stop();
  app = await launch(dataDir);
  // The unlock screen opens the vault by itself; this protection has no prompt.
  await app.run(`
    await until('button.account-row', 10000);
    document.querySelectorAll('button.account-row')[0].click();
    await wait(800);
  `);
  const nextLabel = await app.run(`return document.querySelector('button.account-row').getAttribute('aria-label');`);
  check("vault reopened after a restart, HOTP counter kept (counter 1)", nextLabel?.includes(spaced(referenceHotp(1))), nextLabel);
} catch (error) {
  check("scenario completed", false, error.message);
} finally {
  await app?.stop();
  rmSync(dataDir, { recursive: true, force: true });
}

const failed = results.filter((ok) => !ok).length;
process.stdout.write(`\n${results.length - failed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
