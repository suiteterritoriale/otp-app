# Mobile apps (Android, iOS)

The mobile apps are the web bundle (`dist/`) inside a Capacitor 9 shell. The
native code is limited to what the web cannot do safely:

| File | Role |
| --- | --- |
| `android/app/src/main/java/fr/gouv/anct/suite/totp/NativeVaultPlugin.java` | Keystore key bound to `BiometricPrompt`, vault file, sensitive clipboard, Storage Access Framework save |
| `android/app/src/main/java/fr/gouv/anct/suite/totp/MainActivity.java` | Plugin registration, `FLAG_SECURE`, no recents thumbnail |
| `ios/App/App/NativeVaultPlugin.swift` | Keychain key with `.userPresence`, vault file, local-only expiring clipboard, document picker save, capture detection, app switcher cover |
| `ios/App/App/CapacitorView.swift` | Plugin registration |
| `src/platform/native.ts` | TypeScript side of the plugin |

## Requirements

* **Android**: Android Studio, SDK 37, JDK 21. Minimum Android 11 (API 30),
  needed for `BiometricPrompt` with a `CryptoObject` that also accepts the
  device credential. The device must have a screen lock.
* **iOS**: Xcode with the iOS 16+ SDK, Swift Package Manager (no CocoaPods).
  The device must have a passcode.

## App identity

The repository holds no publisher's identifiers: whoever publishes the app
sets them in a `.env` file (git ignored, template in `.env.example`), read by
`make mobile-build`:

| Variable | Used for | Default |
| --- | --- | --- |
| `MOBILE_APP_ID` | Android application ID, iOS bundle ID | `com.example.totp`, refused by Google Play |
| `MOBILE_APP_NAME` | Name under the launcher icon | `LST Auth` |
| `MOBILE_IOS_TEAM_ID` | Apple team that signs the iOS app | none: simulator only |
| `PRIVACY_POLICY_URL` | Privacy policy linked from the settings (also in the web version), required by both stores | none: no link |
| `LEGAL_NOTICE_URL` | Legal notice linked from the settings (also in the web version) | none: no link |

`capacitor.config.ts` validates the ID and the name, and `cap sync` writes them
into `capacitor.config.json`. `android/app/build.gradle` reads the application
ID and the name from it. For Xcode, `scripts/ios-config.mjs` writes
`ios/App/App/Identity.xcconfig` (git ignored), the base configuration of the
App target. Do not pick the team in Xcode's Signing & Capabilities tab: Xcode
would write it into `project.pbxproj`, where it overrides the xcconfig and
would be committed.

The Java package (`fr.gouv.anct.suite.totp`, `namespace` in
`build.gradle`) is only the package of the sources, and the `typ` of vaults and
backups (see [vault-format.md](vault-format.md)) is a file format identifier:
neither depends on the application ID, nor must change with it.

## Build

```shellscript
make mobile-build          # web bundle + cap sync, in the container
make mobile-android        # then open android/ in Android Studio
make mobile-android-debug  # or build a debug APK with Gradle
make mobile-ios            # then run the App scheme from Xcode
```

`make mobile-build` regenerates the files `cap sync` owns (synced web assets,
`capacitor.config.json`) and `Identity.xcconfig`. Run it after every checkout,
web change or change of `.env`: Gradle refuses to run without
`capacitor.config.json`.

The Capacitor CLI telemetry is turned off by `CAP_TELEMETRY_DISABLED`, set in
`compose.yaml` and in CI. When running `npx cap` on the host, run
`npx cap telemetry off` once, or export that variable.

## Android supply chain

Every file the Android build downloads is checked against a pinned SHA-256:

* the Gradle distribution: `distributionSha256Sum` in
  `android/gradle/wrapper/gradle-wrapper.properties`, from the `.sha256` file
  Gradle publishes next to it;
* every Maven artifact (Android Gradle Plugin, AndroidX, ...):
  `android/gradle/verification-metadata.xml`. The build fails on any
  artifact that is missing from it or does not match;
* `gradle-wrapper.jar`, checked in CI by `gradle/actions/wrapper-validation`.

After updating a Gradle dependency, Capacitor or the Android Gradle Plugin,
run `make android-verification-metadata` and review the diff before
committing it: new entries must come from the expected update only.
`aapt2` is published per OS and only the one of the machine is recorded:
add the other ones by hand (the macOS and Windows checksums are published by
Google Maven as `.sha256` files).

## Icons and splash screens

The logo is `src/assets/logo.svg` (also `public/favicon.svg`). `make
mobile-icons` regenerates every Android launcher icon (legacy, round, adaptive
foreground), the iOS App Store icon and the splash screens from it, using
`rsvg-convert` and Python Pillow on the host. Commit the regenerated files.

## Hot reload

Set `MOBILE_DEV_SERVER_URL=http://<your machine>:8950` before
`make mobile-build`, run `make dev`, and the app loads the Vite dev server.
Debug Android builds get the INTERNET permission and cleartext traffic from
`android/app/src/debug/AndroidManifest.xml` for this purpose.

## Release builds

Release builds must have no network access and no development settings.
Three guards enforce it:

1. `make release-check` (`scripts/check-release-config.mjs`): CSP present in
   `dist/index.html`, no inline script, no `server.url`, no cleartext, WebView
   debugging off, native HTTP bridges off, `Identity.xcconfig` in step with the
   synced config, `package.json` and the number of commits, none of its values
   overridden in the Xcode project, nothing forbidden in the Android manifest.
2. `android/app/build.gradle`, `preReleaseBuild`: refuses a
   `capacitor.config.json` with a dev server, cleartext or WebView debugging.
3. `android/app/build.gradle`, `processReleaseMainManifest`: refuses a merged
   manifest containing the INTERNET permission, whichever library added it.

iOS has no equivalent of guards 2 and 3: run `make release-check` before
archiving.

## Version and build number

The version shown to users (Android `versionName`, iOS `MARKETING_VERSION`) is
the `version` of `package.json`, three numbers without suffix. Change it with
`npm version --no-git-tag-version <version>`, which also updates the lockfile.

The Android `versionCode` and the iOS `CURRENT_PROJECT_VERSION` are the number
of commits (`git rev-list --count HEAD`): nothing to increment by hand, but
both stores refuse a number already used, or on Android a lower one. So:

* build releases from `main`, with its full history: a feature branch can have
  more commits than `main` after a squash merge, and a shallow clone has fewer;
* add at least one commit between two uploads;
* on iOS, run `make mobile-ios` again before archiving: both numbers are
  written into `Identity.xcconfig` at that time. Do not set them in Xcode, which
  would write them into `project.pbxproj`, where they override the xcconfig.

## Android signing

Google Play App Signing holds the app signing key; the keystore here only
holds the upload key. Its credentials are read from
`android/keystore.properties`, git ignored like every `*.jks` and
`*.keystore` file:

```shellscript
cd android
keytool -genkeypair -v -keystore upload.jks -alias upload \
  -keyalg RSA -keysize 4096 -validity 10000
cp keystore.properties.example keystore.properties   # then fill in the passwords
cd .. && make mobile-android-release                 # android/app/build/outputs/bundle/release/app-release.aab
```

`make mobile-android-release` refuses to run without `keystore.properties`.
Without it Gradle still builds an unsigned release, as CI does. Keep the
keystore and its passwords in the team's secret store: a lost upload key can
only be reset through a Google Play support request.

## Manual test checklist

These need a real device and cannot run in CI:

- [ ] Setup on a device without screen lock shows the "set a screen lock" message.
- [ ] Setup prompts for biometrics or the device code, then shows an empty list.
- [ ] Kill and reopen: unlock prompt, cancel shows "Unlock was cancelled", retry works.
- [ ] Enroll a new fingerprint / Face ID: unlock still works.
- [ ] Remove the screen lock, set it again: unlock reports the key is gone and offers to delete the data.
- [ ] Scan a QR code: camera permission prompt, then the confirmation screen.
- [ ] Copy a code: paste works, the clipboard is empty 30 s later (Android: no preview of the content).
- [ ] Android: screenshot is refused, recent apps thumbnail is blank.
- [ ] iOS: start a screen recording, codes are hidden; app switcher shows a blank screen.
- [ ] Export a backup: the save dialog opens, the file decrypts with `tools/decrypt-backup.mjs`.
- [ ] Background the app longer than the lock delay: it locks.
- [ ] VoiceOver / TalkBack: codes read digit by digit, every button has a label.
