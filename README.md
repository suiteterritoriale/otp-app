<p align="center">
  <a href="https://github.com/suiteterritoriale/otp-app/blob/main/CONTRIBUTING.md"><img alt="PRs Welcome" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=shields"/></a>
  <img alt="GitHub commit activity" src="https://img.shields.io/github/commit-activity/m/suiteterritoriale/otp-app"/>
  <a href="https://github.com/suiteterritoriale/otp-app/blob/main/LICENSE">
    <img alt="MIT License" src="https://img.shields.io/github/license/suiteterritoriale/otp-app"/>
  </a>
</p>
<p align="center">
  <a href="docs/">Documentation</a> - <a href="#getting-started-">Getting started</a> - <a href="mailto:contact@suite.anct.gouv.fr">Reach out</a>
</p>

# LST Auth: two-factor authentication codes

LST Auth is the authenticator app of [La Suite territoriale](https://suiteterritoriale.anct.gouv.fr/). It generates the one-time codes that services ask for at sign-in, like Google Authenticator, FreeOTP or Ente Auth, on Android, iOS, macOS, Windows, Linux and the web.

**It works with any service that offers an authenticator app for two-factor authentication**, not only La Suite territoriale: ProConnect, Microsoft, Google, GitHub, banks, administrations... If the service shows a QR code or a key to scan "with your authenticator app", LST Auth can add it. It uses the standard TOTP and HOTP codes, so you can move your accounts to or from any other authenticator app at any time.

<table>
  <tr>
    <td><img src="docs/screenshots/en/readme/01-welcome.png" alt="Welcome screen" width="200"/></td>
    <td><img src="docs/screenshots/en/readme/02-first-run.png" alt="First run guide" width="200"/></td>
    <td><img src="docs/screenshots/en/readme/03-accounts.png" alt="Account list with codes" width="200"/></td>
    <td><img src="docs/screenshots/en/readme/04-add.png" alt="Ways to add an account" width="200"/></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/en/readme/05-account.png" alt="Account details" width="200"/></td>
    <td><img src="docs/screenshots/en/readme/06-export.png" alt="Export and backup" width="200"/></td>
    <td><img src="docs/screenshots/en/readme/07-settings.png" alt="Settings" width="200"/></td>
    <td><img src="docs/screenshots/en/readme/08-backup-reminder.png" alt="Backup reminder" width="200"/></td>
  </tr>
</table>

French screenshots: [docs/screenshots/fr/readme](docs/screenshots/fr/readme). All screenshots are regenerated with `make screenshots`, see [Screenshots](#screenshots-).

## Why use LST Auth ❓

### Standard two-factor codes, for any service
* 🌐 Works with every service that supports authenticator apps, not just La Suite territoriale
* 🔢 TOTP and HOTP codes ([RFC 6238](https://www.rfc-editor.org/rfc/rfc6238), [RFC 4226](https://www.rfc-editor.org/rfc/rfc4226)), SHA-1, SHA-256 and SHA-512, 6 to 8 digits, and Steam Guard codes
* 📷 Add accounts by scanning a QR code, from an image, by pasting a link or by typing the key
* 🔁 Import from Google Authenticator transfer QR codes and from `otpauth://` lists, exported by most other authenticator apps
* 👆 Tap an account to copy its code, search when the list gets long

### Made for everyone
* 🧭 Step by step first run, plain words, labeled buttons
* 💾 Reminds you to make a backup until your accounts are covered

### Your accounts stay yours
* 📦 Encrypted backup file, readable without the app by any standard JOSE tool
* 📤 Transfer to another app with Google Authenticator compatible QR codes, or a plain `otpauth://` export
* 🚫 Export is always free and never locked

### Security first
* 🔐 Vault encrypted with a key held by the device (Android Keystore, iOS and macOS Keychain, Windows Hello), released only after Face ID, Touch ID, fingerprint or the device code
* 🔑 On the web, protected by a passkey
* ✈️ Works offline: no network permission, no account, no analytics, no tracking
* 🙈 Screenshots blocked (Android, macOS, Windows), codes hidden during screen recording (iOS), sensitive clipboard cleared after 30 seconds
* 🧾 Auditable: standard formats (JWE, otpauth), WebCrypto only, no crypto library, documented [threat model](docs/threat-model.md)

### Accessible and bilingual
* ♿ Screen reader friendly: codes read digit by digit, labelled controls
* 🇫🇷 French and English

## Getting started 🔧

### Prerequisite

You only need a recent version of Docker and [Docker Compose](https://docs.docker.com/compose/install). Node.js runs in a container.

```shellscript
$ docker -v
$ docker compose version
```

### Run the web app

```shellscript
$ make bootstrap   # install dependencies from the lockfile
$ make dev         # http://localhost:8919
```

Run `make help` to list every command.

### Run the production web server

The web version ships as a Docker image: Caddy serving the static build with strict security headers, as for the Messages frontend.

```shellscript
$ make web         # http://localhost:8952
```

Details in [docs/web.md](docs/web.md).

### Checks

```shellscript
$ make check       # lint, typecheck, tests, npm audit
```

### Mobile apps

The Android and iOS apps are the same web app in a [Capacitor](https://capacitorjs.com/) shell, with a small native plugin for the key store, the clipboard and files. Native builds run on the host:

* **Android**: Android Studio with SDK 37 and JDK 21. `make mobile-android` builds the web bundle and opens the project; `make mobile-android-debug` builds a debug APK.
* **iOS** (macOS): Xcode with the iOS 16+ SDK. `make mobile-ios` builds the web bundle and opens Xcode.

The application ID, the name and the Apple team come from a `.env` file (see `.env.example`): the repository holds no publisher's identifiers. Before a store release, `make release-check` fails if the build carries development settings. Details in [docs/mobile.md](docs/mobile.md).

### Desktop apps

macOS, Windows and Linux get the same web app in [Electron](https://www.electronjs.org/), with a small native addon for Touch ID and Windows Hello. Builds run on the host, with Node 26:

```shellscript
$ make desktop-run       # build and start the app
$ make desktop-package   # package it for this OS in build/desktop/out
```

Details, signing and security choices in [docs/desktop.md](docs/desktop.md).

### Recover a backup without the app

```shellscript
$ node tools/decrypt-backup.mjs lst-auth-2026-12-14.totp-backup.json
Backup code: ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23
otpauth://totp/Example:alice?secret=...
```

### Screenshots 📸

`scripts/screenshots.mjs` drives a headless Chrome or Chromium on the host (no dependency, `CHROME_PATH` to choose the binary). It builds and serves the app, creates a fresh vault with fictitious accounts and a frozen clock, and captures the same screens in French and English, so every run gives the same images.

```shellscript
$ make screenshots         # README images, docs/screenshots/{fr,en}/readme
$ make screenshots-store   # store listings, screenshots/{fr,en}/<profile>
$ node scripts/screenshots.mjs --store --url https://auth.example.gouv.fr   # against a running instance
```

| Profile | Size (px) | For |
| --- | --- | --- |
| `ios-6.9` | 1320 × 2868 | App Store, iPhone 6.9" |
| `ios-6.5` | 1284 × 2778 | App Store, iPhone 6.5" |
| `ios-6.1` | 1206 × 2622 | App Store, iPhone 6.1" |
| `ipad-13` | 2064 × 2752 | App Store, iPad 13" |
| `android-phone` | 1080 × 1920 | Google Play, phone |
| `android-tablet` | 1800 × 3200 | Google Play, tablet |
| `desktop` | 1280 × 800 | Browser or desktop window, on demand: `--profiles desktop` |

Store images are JPEG without alpha channel, as both stores require.

## Documentation 📚

* [Architecture](docs/architecture.md)
* [Threat model](docs/threat-model.md)
* [Vault and backup format](docs/vault-format.md)
* [otpauth URI handling](docs/otpauth.md)
* [Mobile apps](docs/mobile.md)
* [Desktop apps](docs/desktop.md)
* [Web version hosting](docs/web.md)

## Contributing 🙌

This project is intended to be community-driven, so please, do not hesitate to get in touch if you have any question related to our implementation or design decisions.

Security issues: see [SECURITY.md](SECURITY.md), please do not open a public issue.

## License 📝

This work is released under the MIT License (see [LICENSE](LICENSE)).

LST Auth is developed by the [Agence nationale de la cohésion des territoires (ANCT)](https://agence-cohesion-territoires.gouv.fr/) as part of [La Suite territoriale](https://suiteterritoriale.anct.gouv.fr/).

While LST Auth is a public-driven initiative, our license choice is an invitation for private sector actors to use, sell and contribute to the project. Forks must not use the name, logo or branding of the French State or of La Suite territoriale.
