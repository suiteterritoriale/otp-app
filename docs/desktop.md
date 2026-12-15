# Desktop app (macOS, Windows, Linux)

The desktop app is the web bundle (`dist/`) in an Electron shell, which ships
its own Chromium: it does not depend on the web engine of the OS. The native
code is limited to the key store and the clipboard.

| File | Role |
| --- | --- |
| `desktop/src/main.ts` | Main process: window, `app://` scheme, network and permission guards, IPC API |
| `desktop/src/preload.cts` | Exposes the IPC API to the page as `window.lstDesktop`, nothing else |
| `desktop/src/bridge.ts` | Types of that API, shared with `src/platform/desktop.ts` |
| `desktop/src/keystore.ts` | Key wrapping (AES-256-GCM), device and keyring key sources |
| `desktop/src/files.ts` | Vault file: atomic writes, compare and swap |
| `desktop/src/renderer-files.ts`, `validate.ts` | Files served to the page, checks of IPC arguments |
| `desktop/native/darwin.m` | macOS: Keychain key with `.userPresence`, concealed clipboard |
| `desktop/native/win32.cpp` | Windows: Windows Hello key, clipboard excluded from history |
| `scripts/desktop.mjs` | Build, run, package, sign |
| `scripts/desktop-e2e.mjs` | End-to-end tests (CI on Linux) |

## Build

Requirements: Node 26 on the host. macOS: Xcode command line tools.
Windows: Visual Studio 2022 with the C++ desktop tools (the ARM64 tools for
`--arch arm64`). Linux: nothing more.

```shellscript
make desktop-run       # build, then start with the development Electron
make desktop-package   # build/desktop/out/, for this OS
make desktop-e2e       # end-to-end tests (Linux server: xvfb-run make desktop-e2e)
```

Without make (Windows): `npm run build`, then
`node scripts/desktop.mjs native` and `node scripts/desktop.mjs run` or
`package`, with `--arch x64` or `--arch arm64`.

The native addon is compiled with `clang` or `cl` against
[Node-API](https://nodejs.org/api/n-api.html) headers only
(`node-api-headers`): no node-gyp, no Electron headers, one binary per OS and
architecture (universal on macOS). Development builds keep their data in
`LST Auth (development)`, apart from an installed app.

## Security design

- **Process isolation**: renderer sandbox, context isolation, no Node.js in
  the page. The preload exposes a fixed list of functions; the main process
  checks that each call comes from the app page in the main window and
  validates every argument (`validate.ts`).
- **No network**: the page is served from `app://lst-auth` by the main
  process, from the files of the build only. Every other request is cancelled
  by the session, whatever the CSP says. No permission is granted except the
  camera (video only) for the QR scanner. Navigation to another origin and new
  windows are refused; `https:` links open in the user's browser. Spell
  checking and downloads are off.
- **Fuses** (flipped by `scripts/desktop.mjs package`): no `ELECTRON_RUN_AS_NODE`,
  no `NODE_OPTIONS`, no `--inspect`, app loaded only from `app.asar`, ASAR
  integrity checked (macOS and Windows; Electron does not support it on
  Linux). A packaged build also exits if started with remote debugging
  switches.
- **Screen capture**: the window is excluded from screenshots and screen
  sharing on macOS and Windows (`setContentProtection`). Electron documents
  that macOS apps using ScreenCaptureKit can still capture it. Not available
  on Linux.
- **Lock**: on top of the lock delay when the window is hidden and the
  5 minute idle lock, the app locks when the session locks or the computer
  sleeps (`powerMonitor`).
- **Clipboard**: a copied code is cleared after 30 seconds, and when the app
  quits, if it is still in the clipboard. macOS: marked
  `org.nspasteboard.ConcealedType`. Windows: excluded from clipboard history,
  cloud clipboard and monitors. Linux: plain text.
- **Single instance**: a second launch focuses the running window, so one
  process writes the vault.

## Key storage

The vault format is in [vault-format.md](vault-format.md). The key
encryption key never reaches the page: the main process receives the content
key from the page to wrap or returns it unwrapped, as the mobile native code
does.

| OS | `device` protection | Without it |
| --- | --- | --- |
| macOS | Keychain item, `.userPresence`: Touch ID or the account password | `browser`: key encrypted by `safeStorage` (Keychain) |
| Windows | Windows Hello key in the TPM: face, fingerprint or PIN | `browser`: key encrypted by `safeStorage` (DPAPI) |
| Linux | none: no standard key store asks for the user | `browser`: key encrypted by `safeStorage` (Secret Service, KWallet), in clear without a keyring |

The `browser` mode on desktop is the same opt-in "no protection" mode as in
the browser, with the same warning: any program of the user's session can
read the key.

- **macOS**: the data protection keychain requires the app to be signed with
  a `keychain-access-groups` entitlement, which a Developer ID provisioning
  profile must authorize. Unsigned and development builds cannot create the
  key: use the `browser` mode to develop.
- **Windows**: the Windows Hello key is per user, not per app. Another program
  of the same user can ask Windows Hello to sign with it, which shows the
  Windows Hello prompt. Setup shows two prompts (create the key, then use
  it).

## Signing and notarization

`scripts/desktop.mjs package` signs when these variables are set:

| OS | Variables |
| --- | --- |
| macOS | `APPLE_SIGN_IDENTITY` ("Developer ID Application: ..."), `APPLE_TEAM_ID`, `APPLE_PROVISIONING_PROFILE` (Developer ID profile with keychain sharing for `fr.gouv.anct.suite.totp`); notarization: `APPLE_API_KEY` (.p8 path), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` |
| Windows | `WINDOWS_CERTIFICATE_FILE` and `WINDOWS_CERTIFICATE_PASSWORD`, or `WINDOWS_SIGN_WITH_PARAMS` (signtool parameters, e.g. a cloud HSM); `WINDOWS_TIMESTAMP_SERVER` |

macOS builds use the hardened runtime; the entitlements are generated at
signing time: JIT (V8), camera, and the keychain group on the app only.

## Supply chain

- Electron and the packaging tools are development dependencies, pinned in
  `package-lock.json` like the rest. The app itself has no npm dependency at
  runtime in the main process.
- Install scripts stay disabled. The Electron binaries (development binary and
  packaging zips) are downloaded by `@electron/get` and checked against
  `checksums.json` shipped in the `electron` package, whose integrity the
  lockfile pins.
- The native addon is built from source in this repository, in CI on every
  OS.

## Updates

The app never connects to the network, so it has no auto-updater. Chromium
fixes reach users only through new releases:

- publish a release for every Electron security release of the major in use,
  and move to a new major before it leaves the supported window (the latest
  three);
- distribute through channels that update for the user without the app going
  online (Microsoft Store or winget, Homebrew cask, Flathub or a distribution
  repository).

The app only loads its own files, which limits what an engine bug exposes.
QR code images are decoded by zxing-cpp inside WebAssembly, never by
Chromium's image decoders.

## Linux packaging

Chromium's sandbox needs unprivileged user namespaces or the setuid
`chrome-sandbox` helper. Ubuntu 24.04 restricts user namespaces through
AppArmor, so a plain archive of `build/desktop/out` does not start there: the
distribution format (deb with an AppArmor profile, Flatpak with zypak) must
take care of it.

## Manual test checklist

- [ ] macOS (signed build): setup asks for Touch ID or the password; unlock after restart asks again; cancel shows "Cancelled. You can try again."
- [ ] Windows: setup without Windows Hello shows the Windows Hello message; with it, two prompts, then unlock asks for Windows Hello.
- [ ] Windows: reset the PIN: unlock reports the key is gone.
- [ ] Screenshot and screen sharing show a blank window (macOS, Windows).
- [ ] Copy a code: paste works; it is absent from Win+V history and from macOS clipboard managers; the clipboard is empty 30 s later.
- [ ] Lock the session or sleep: the app is locked when back.
- [ ] Scan a QR code with the webcam: camera permission prompt (macOS), then the confirmation screen.
- [ ] Export a backup: the save dialog opens, the file decrypts with `tools/decrypt-backup.mjs`.
- [ ] A second launch focuses the existing window.
