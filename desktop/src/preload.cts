// Runs in the sandboxed page before the app, with access to Electron's IPC
// only. Exposes the main process API as window.lstDesktop (bridge.ts) and
// nothing else: no Node.js, no generic IPC access.

import electron = require("electron");
import type { DesktopBridge } from "./bridge.js";

const { contextBridge, ipcRenderer } = electron;

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(`lst:${channel}`, ...args);

const bridge: DesktopBridge = {
  os: process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux",
  status: () => invoke("status"),
  createKey: (slot) => invoke("createKey", slot),
  deleteKey: (slot) => invoke("deleteKey", slot),
  wrapKey: (slot, key, reason) => invoke("wrapKey", slot, key, reason),
  unwrapKey: (slot, wrapped, reason) => invoke("unwrapKey", slot, wrapped, reason),
  readVault: () => invoke("readVault"),
  writeVault: (data, previous) => invoke("writeVault", data, previous),
  deleteVault: () => invoke("deleteVault"),
  copySensitive: (text, clearAfterSeconds) => invoke("copySensitive", text, clearAfterSeconds),
  saveFile: (filename, content) => invoke("saveFile", filename, content),
  onLockRequest(listener) {
    const handler = () => listener();
    ipcRenderer.on("lst:lock", handler);
    return () => {
      ipcRenderer.removeListener("lst:lock", handler);
    };
  },
};

contextBridge.exposeInMainWorld("lstDesktop", bridge);
