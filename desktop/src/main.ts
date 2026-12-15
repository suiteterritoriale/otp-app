// Electron main process. Serves the web build on app://lst-auth, refuses every
// other request, and answers the IPC API used by src/platform/desktop.ts
// (types in bridge.ts, exposed by preload.cts). Security choices are listed
// in docs/desktop.md.

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  protocol,
  safeStorage,
  session,
  shell,
  type IpcMainInvokeEvent,
} from "electron";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DesktopResult, DesktopSlot, DesktopStatus } from "./bridge.js";
import { DesktopFailure } from "./errors.js";
import { vaultFile } from "./files.js";
import {
  decodeKey,
  deviceKekSource,
  KEY_BYTES,
  keyringKekSource,
  unwrapWith,
  wrapWith,
  type KekSource,
  type NativeAddon,
} from "./keystore.js";
import { isAppUrl, ORIGIN, resolveRendererFile, SCHEME } from "./renderer-files.js";
import * as validate from "./validate.js";

const here = dirname(fileURLToPath(import.meta.url));
const RENDERER_DIR = join(here, "renderer");
const ENTRY_URL = `${ORIGIN}/index.html`;
const MAX_REASON_CHARS = 200;

// A packaged build refuses the switches that let another program attach a
// debugger (the Node ones are also disabled by fuses, see scripts/desktop.mjs).
const DEBUG_SWITCHES = [
  "remote-debugging-port",
  "remote-debugging-pipe",
  "remote-debugging-address",
  "inspect",
  "inspect-brk",
  "inspect-port",
  "js-flags",
];
if (app.isPackaged && DEBUG_SWITCHES.some((name) => app.commandLine.hasSwitch(name))) {
  app.exit(1);
}

// Development builds keep their data apart from an installed app.
if (!app.isPackaged) {
  app.setPath("userData", process.env.LST_DESKTOP_DATA_DIR || join(app.getPath("appData"), "LST Auth (development)"));
}

app.enableSandbox();
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

function developmentLog(message: string): void {
  if (!app.isPackaged) process.stderr.write(`${message}\n`);
}

function loadAddon(): NativeAddon | null {
  if (process.platform !== "darwin" && process.platform !== "win32") return null;
  try {
    return createRequire(import.meta.url)(join(here, "native", "lst_native.node")) as NativeAddon;
  } catch (error) {
    developmentLog(`Native key store unavailable: ${String(error)}`);
    return null;
  }
}

const addon = loadAddon();
const deviceSource: KekSource | null = addon ? deviceKekSource(addon, process.platform) : null;
let browserSource: KekSource | null = null;
let vault: ReturnType<typeof vaultFile> | null = null;
let mainWindow: BrowserWindow | null = null;

function source(slot: DesktopSlot): KekSource {
  const found = slot === "device" ? deviceSource : browserSource;
  if (!found) throw new DesktopFailure("Not available on this computer", "NOT_SECURE");
  return found;
}

function vaultStore(): ReturnType<typeof vaultFile> {
  if (!vault) throw new DesktopFailure("Not ready", "FAILED");
  return vault;
}

// ---- Clipboard ---------------------------------------------------------------

let copied: string | null = null;
let clipboardTimer: NodeJS.Timeout | undefined;

/** Clears the clipboard if it still holds the code the app copied. */
async function clearCopied(): Promise<void> {
  clearTimeout(clipboardTimer);
  const expected = copied;
  copied = null;
  if (expected !== null && (await clipboard.readText()) === expected) clipboard.clear();
}

async function copySensitive(text: string, delaySeconds: number): Promise<void> {
  if (addon) addon.writeSensitiveText(text);
  else await clipboard.writeText(text);
  copied = text;
  clearTimeout(clipboardTimer);
  clipboardTimer = setTimeout(() => void clearCopied(), delaySeconds * 1000);
}

// ---- Files ---------------------------------------------------------------------

async function saveFile(name: string, content: string): Promise<boolean> {
  if (!mainWindow) return false;
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: join(app.getPath("documents"), name),
    properties: ["showOverwriteConfirmation", "createDirectory"],
  });
  if (result.canceled || !result.filePath) return false;
  await writeFile(result.filePath, content, { encoding: "utf8", mode: 0o600 });
  return true;
}

// ---- IPC -------------------------------------------------------------------------

/** Only the app page loaded in the main window may call the API. */
function fromAppPage(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  return (
    mainWindow !== null &&
    event.sender === mainWindow.webContents &&
    frame !== null &&
    frame === event.sender.mainFrame &&
    isAppUrl(frame.url)
  );
}

function handle<T>(channel: string, action: (...args: unknown[]) => Promise<T>): void {
  ipcMain.handle(`lst:${channel}`, async (event, ...args: unknown[]): Promise<DesktopResult<T>> => {
    if (!fromAppPage(event)) return { ok: false, code: "FAILED", message: "Untrusted sender" };
    try {
      return { ok: true, value: await action(...args) };
    } catch (error) {
      if (error instanceof DesktopFailure) return { ok: false, code: error.code, message: error.message };
      developmentLog(`IPC ${channel} failed: ${String(error)}`);
      return { ok: false, code: "FAILED", message: "Unexpected error" };
    }
  });
}

function registerIpc(): void {
  handle("status", async (): Promise<DesktopStatus> => ({ device: deviceSource ? await deviceSource.available() : false }));

  handle("createKey", async (slot) => {
    await source(validate.slot(slot)).create();
    return null;
  });

  handle("deleteKey", async (slot) => {
    await source(validate.slot(slot)).destroy();
    return null;
  });

  handle("wrapKey", async (slot, key, reason) => {
    const kekSource = source(validate.slot(slot));
    const text = validate.text(reason, MAX_REASON_CHARS);
    const cek = decodeKey(validate.text(key, 64), KEY_BYTES);
    try {
      return await wrapWith(kekSource, cek, text);
    } finally {
      cek.fill(0);
    }
  });

  handle("unwrapKey", async (slot, wrapped, reason) => {
    const cek = await unwrapWith(
      source(validate.slot(slot)),
      validate.wrappedKey(wrapped),
      validate.text(reason, MAX_REASON_CHARS),
    );
    try {
      return cek.toString("base64");
    } finally {
      cek.fill(0);
    }
  });

  handle("readVault", () => vaultStore().read());

  handle("writeVault", async (data, previous) => {
    await vaultStore().write(
      validate.text(data, validate.MAX_CONTENT_CHARS),
      validate.nullableText(previous, validate.MAX_CONTENT_CHARS),
    );
    return null;
  });

  handle("deleteVault", async () => {
    await vaultStore().delete();
    return null;
  });

  handle("copySensitive", async (text, delay) => {
    await copySensitive(validate.text(text, 64), validate.seconds(delay));
    return null;
  });

  handle("saveFile", (name, content) =>
    saveFile(validate.filename(name), validate.text(content, validate.MAX_CONTENT_CHARS)),
  );
}

// ---- Web contents --------------------------------------------------------------------

function openExternal(url: string): void {
  try {
    // Links to the source code and services: handed to the user's browser.
    if (new URL(url).protocol === "https:") void shell.openExternal(url);
  } catch {
    // Not a URL.
  }
}

function configureSession(): void {
  const ses = session.defaultSession;
  // Nothing leaves the app: only its own files load.
  ses.webRequest.onBeforeRequest((details, callback) => {
    const allowed =
      isAppUrl(details.url) ||
      details.url.startsWith(`blob:${ORIGIN}/`) ||
      details.url.startsWith("data:") ||
      (!app.isPackaged && details.url.startsWith("devtools://"));
    callback({ cancel: !allowed });
  });
  // The camera, for the QR code scanner, is the only permission.
  ses.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const mediaTypes = "mediaTypes" in details ? (details.mediaTypes ?? []) : [];
    callback(
      permission === "media" &&
        isAppUrl(details.requestingUrl) &&
        mediaTypes.length > 0 &&
        mediaTypes.every((type) => type === "video"),
    );
  });
  ses.setPermissionCheckHandler((_contents, permission, origin) => permission === "media" && origin === ORIGIN);
  ses.setDevicePermissionHandler(() => false);
  ses.setSpellCheckerEnabled(false);
  ses.on("will-download", (event) => event.preventDefault());

  protocol.handle(SCHEME, async (request) => {
    const file = request.method === "GET" ? resolveRendererFile(RENDERER_DIR, request.url) : null;
    if (!file) return new Response(null, { status: 404 });
    try {
      const body = await readFile(file.path);
      return new Response(body, {
        headers: { "content-type": file.type, "x-content-type-options": "nosniff", "cache-control": "no-store" },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

app.on("web-contents-created", (_event, contents) => {
  contents.on("will-navigate", (event) => {
    if (isAppUrl(event.url) || (!app.isPackaged && event.url.startsWith("devtools://"))) return;
    event.preventDefault();
    openExternal(event.url);
  });
  contents.on("will-redirect", (event) => {
    if (!isAppUrl(event.url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
});

function createWindow(): void {
  const window = new BrowserWindow({
    // Phone-sized, as the app is laid out (docs/architecture.md).
    width: 420,
    height: 760,
    minWidth: 360,
    minHeight: 560,
    title: "LST Auth",
    show: false,
    backgroundColor: "#ffffff",
    autoHideMenuBar: true,
    ...(process.platform === "linux" ? { icon: join(here, "icon.png") } : {}),
    webPreferences: {
      preload: join(here, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      navigateOnDragDrop: false,
      safeDialogs: true,
      devTools: !app.isPackaged,
    },
  });
  // Hidden from screenshots and screen sharing (macOS, Windows).
  window.setContentProtection(true);
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });
  mainWindow = window;
  void window.loadURL(ENTRY_URL);
}

function setMenu(): void {
  // macOS needs the Edit menu for copy and paste shortcuts in text fields.
  Menu.setApplicationMenu(
    process.platform === "darwin"
      ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }])
      : null,
  );
}

function requestLock(): void {
  mainWindow?.webContents.send("lst:lock");
}

async function start(): Promise<void> {
  const dataDir = app.getPath("userData");
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  vault = vaultFile(join(dataDir, "vault.json"));
  browserSource = keyringKekSource(join(dataDir, "keyring-key.json"), safeStorage);
  configureSession();
  registerIpc();
  setMenu();
  powerMonitor.on("lock-screen", requestLock);
  powerMonitor.on("suspend", requestLock);
  powerMonitor.on("user-did-resign-active", requestLock);
  createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on("window-all-closed", () => app.quit());
  // Clear a code still in the clipboard before quitting.
  app.on("will-quit", (event) => {
    if (copied === null) return;
    event.preventDefault();
    void clearCopied().finally(() => app.quit());
  });
  app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      developmentLog(`Startup failed: ${String(error)}`);
      app.exit(1);
    });
}
