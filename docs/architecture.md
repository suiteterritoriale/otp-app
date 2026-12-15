# Architecture

One web codebase (React, Vite, TanStack Router, La Suite ui-kit) runs:

- in the browser (web version),
- inside Capacitor on Android and iOS,
- inside Electron on macOS, Windows and Linux.

```
src/
  core/       Pure TypeScript, no DOM and no dependency. Everything security
              sensitive: base32, HOTP/TOTP, otpauth and Google migration
              parsing, JWE, vault, backups. Unit tested, parsers fuzzed.
  platform/   What differs per platform, behind the Platform interface
              (types.ts): key store, vault storage, clipboard, file saving,
              screen capture events.
                web.ts          IndexedDB, WebAuthn PRF passkeys, browser key
                native.ts       calls the NativeVault Capacitor plugin
                desktop.ts      calls the Electron main process (window.lstDesktop)
                gcmkw-store.ts  key store shared by native.ts and desktop.ts
  app/        React UI. Never touches raw secrets except to export them.
  i18n/       French and English strings, typed.
android/      Capacitor Android project. NativeVaultPlugin.java, MainActivity.java.
ios/          Capacitor iOS project. NativeVaultPlugin.swift, CapacitorView.swift.
desktop/      Electron main process and preload (src/), native key store
              addon for macOS and Windows (native/), icons. docs/desktop.md.
tools/        decrypt-backup.mjs: standalone backup decryption.
scripts/      check-release-config.mjs (release guard), e2e.mjs and
              desktop-e2e.mjs (end-to-end tests), desktop.mjs (desktop build),
              screenshots.mjs, generate-icons.sh; lib/browser.mjs drives
              Chrome and Electron over the DevTools protocol.
```

## Data flow

1. **Setup**: the user picks a protection. The key store creates a wrapping
   key (native: Keystore / Keychain; desktop: Keychain, Windows Hello or the
   keyring; web: passkey or browser key) and wraps a fresh CEK. `VaultSession.create` writes an empty vault JWE.
2. **Unlock**: the key store unwraps the CEK (biometric prompt, passkey
   prompt). It is imported as a non-extractable AES-GCM `CryptoKey`. The vault
   is decrypted, each secret is imported as a non-extractable HMAC `CryptoKey`
   and the plaintext is dropped. The UI only receives account metadata and
   these keys.
3. **Codes**: computed by WebCrypto HMAC from the non-extractable keys.
4. **Changes**: `VaultSession.update` decrypts, applies the change, encrypts
   with the same CEK and a new IV, and the platform persists the result.
   Updates are serialized.
5. **Lock**: the session (CEK and HMAC keys) is dropped.

## Dependencies

Runtime: React, TanStack Router, `@gouvfr-lasuite/ui-components` (and its
required `@tanstack/react-query` peer), Capacitor core and platforms, `zxing-wasm`
(QR codes), `@fontsource` icon fonts. No crypto library: WebCrypto only.

The ui-kit brings many transitive packages (data grid, PDF viewer, ...) that
the app does not import; they are tree-shaken from the bundle but remain in
`node_modules` and in the audit surface.

Development: TypeScript, Vite, Vitest, fast-check, ESLint, the Capacitor CLI,
`jose`, which is only used in tests to prove interoperability, and for the
desktop app Electron, `@electron/packager`, `@electron/fuses`, the signing
tools and `node-api-headers`.

## Desktop

Electron was chosen over shells that use the OS web engine (Tauri, Wails) so
the app does not depend on the WebView version of each OS, and over Servo,
which has no WebAuthn and no stable embedding API yet. Its `safeStorage` has
no user verification, so the `device` key store is a small native addon of
our own (`docs/desktop.md`).

### Layout on wide screens

There is one layout, the phone one, everywhere. On a window at least 48rem
wide and 36rem tall, outside the native mobile apps (`html.native`), the app
sits in a centered 28rem card with its own scroll, on a grey background:
`styles.css`, "Wide screens". The desktop app should open in a phone-sized
window (around 420 × 760), like Proton Authenticator or the former Authy
Desktop, and gets the card when maximized. Users find the same screens and
wording on every device; a multi-pane desktop layout (Bitwarden, 1Password)
was not kept, it serves large vaults rather than a short list of codes.
