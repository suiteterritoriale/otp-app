# Vault and backup format

Both the on-device vault and the backup files are JSON Web Encryption objects
([RFC 7516](https://www.rfc-editor.org/rfc/rfc7516)) in the General JSON
Serialization, using algorithms from
[RFC 7518](https://www.rfc-editor.org/rfc/rfc7518). The decrypted payload is a
JSON document listing standard `otpauth://` URIs.

Using an IETF standard instead of a custom format means:

- any JOSE library can decrypt a backup, without this app (see
  [Decrypting without the app](#decrypting-without-the-app));
- every algorithm is a WebCrypto primitive, the app has no crypto dependency;
- the "unlock slots" design (several ways to unwrap one content key) is the
  JWE `recipients` array, not something we invented.

The implementation is in `src/core/jwe.ts`, `src/core/vault.ts` and
`src/core/backup.ts`. Interoperability is tested in both directions against
[panva/jose](https://github.com/panva/jose) (`src/core/jwe.test.ts`) and was
checked against Python [jwcrypto](https://github.com/latchset/jwcrypto).

## Supported profile

The parser accepts only this subset and rejects anything else (`src/core/jwe.ts`,
`parseJwe`):

| Item | Value |
| --- | --- |
| Serialization | General JSON. Members: `protected`, `recipients`, `iv`, `ciphertext`, `tag`. No `aad`, no `unprotected`. |
| Content encryption (`enc`) | `A256GCM`: AES-256-GCM, 96-bit IV, 128-bit tag. AAD is the ASCII `protected` member, as RFC 7516 specifies. |
| Key management (`alg`) | `A256KW`, `A256GCMKW`, `PBES2-HS512+A256KW` |
| Not supported | `zip`, `crit`, `dir`, any RSA or ECDH algorithm, any other `enc` |
| Limits | 1 to 16 recipients, ciphertext up to 4 MiB, PBES2 count from 1 000 to 10 000, PBES2 salt from 8 to 64 bytes |

Header parameters in the protected header and in each recipient header must be
disjoint (RFC 7516 section 7.2.1). Key management parameters are read from the
joint header, so files whose `iv`/`tag` sit in the protected header (as
panva/jose writes them for a single recipient) are accepted.

## Payload

```json
{
  "format": "fr.gouv.anct.suite.totp.backup",
  "version": 1,
  "entries": [
    { "uri": "otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP...&issuer=Example&algorithm=SHA1&digits=6&period=30" }
  ]
}
```

- `format` is `fr.gouv.anct.suite.totp.vault` for the vault and
  `fr.gouv.anct.suite.totp.backup` for backups. It is repeated as `typ` in the
  protected header, so a vault cannot be passed off as a backup or the reverse.
- `version` is `1`. Any other value is rejected.
- Vault entries also carry an `id` (UUID) used by the UI. Backups omit it.
- Each `uri` is parsed with the rules of [otpauth.md](otpauth.md). Unknown
  members are ignored, so later versions can add fields such as notes.

## The vault

Stored on the device only:

| Platform | Location |
| --- | --- |
| Android | `noBackupFilesDir/vault.json`, written with `AtomicFile`, excluded from backups and device transfers |
| iOS | `Application Support/vault.json`, `NSFileProtectionComplete`, atomic write, excluded from backups |
| Web | IndexedDB, database `totp-app`, key `vault` |
| Desktop | `vault.json` in the app data directory (`~/Library/Application Support/LST Auth`, `%APPDATA%\LST Auth`, `~/.config/LST Auth`), mode 0600, atomic write |

The content key (CEK) is random (32 bytes from the platform CSPRNG). It has one
recipient per unlock method, identified by `kid`:

### `kid: "device"` (Android, iOS, macOS, Windows), `A256GCMKW`

The CEK is wrapped with AES-256-GCM by a key encryption key held by the OS:

- **Android**: AES-256 key in the Android Keystore (StrongBox when available),
  `setUserAuthenticationRequired(true)` with
  `setUserAuthenticationParameters(0, BIOMETRIC_STRONG | DEVICE_CREDENTIAL)`.
  Every wrap and unwrap runs through `BiometricPrompt.CryptoObject`: the
  Keystore only performs the operation after the user authenticated, so
  faking the "authentication succeeded" callback does not unlock anything.
  The key survives new fingerprint enrollments (the device credential remains
  a valid factor) and is destroyed if the screen lock is removed.
- **iOS**: 32 random bytes stored as a Keychain item with
  `kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly` and the `.userPresence`
  access control (Face ID, Touch ID or passcode). The item never syncs, is not
  in backups and is deleted if the passcode is removed. The wrap uses CryptoKit
  `AES.GCM`.
- **macOS**: the same Keychain item as iOS (Touch ID or the account password),
  in the data protection keychain. The desktop main process wraps with Node's
  `aes-256-gcm` (`desktop/src/keystore.ts`).
- **Windows**: a Windows Hello key (`KeyCredentialManager`, RSA in the TPM)
  can only sign. Its RSASSA-PKCS1-v1_5 signature of the fixed challenge
  `fr.gouv.anct.suite.totp/windows-hello-challenge/v1` is deterministic, so it
  goes through HKDF-SHA-256 (empty salt, info
  `fr.gouv.anct.suite.totp/windows-hello-kek/v1`) to the AES-256 key
  encryption key. Only that TPM key can produce it, after face, fingerprint or
  PIN verification. KeePassXC and Bitwarden use the same construction.

The native code returns the IV, ciphertext and tag, which become the `iv` and
`tag` recipient header parameters and `encrypted_key`.

### `kid: "passkey"` (web), `A256KW`

A WebAuthn passkey with the
[PRF extension](https://w3c.github.io/webauthn/#prf-extension) and
`userVerification: "required"`. The 32-byte PRF output for a random 32-byte
salt goes through HKDF-SHA-256 (empty salt, info
`fr.gouv.anct.suite.totp/passkey-kek/v1`) to an AES-256 key wrapping key.
Extra recipient header parameters: `credential_id` and `prf_salt`
(base64url).

### `kid: "browser"` (web, opt-in), `A256KW`

A non-extractable AES-KW `CryptoKey` generated by the browser and stored in
IndexedDB. It protects against copying the vault data alone, but not against
anyone using the same browser profile. The UI requires an explicit
acknowledgement before choosing it.

### `kid: "browser"` (desktop, opt-in), `A256GCMKW`

The same mode on desktop, and the only one on Linux, which has no key store
with user verification. 32 random bytes in `keyring-key.json` next to the
vault, encrypted by Electron's `safeStorage` (Keychain, DPAPI, Secret Service
or KWallet) when the OS offers it, in clear otherwise (`"protected": false`).
Any program of the user's session can get it.

### Changing the protection

A vault in `browser` mode can be moved to a passkey (web) or to the device
key (desktop) from the settings. The
CEK is not extractable, so it cannot be wrapped for a new recipient: the app
decrypts the entries and writes a new vault with a fresh CEK and a single
new recipient. The old browser key is deleted only once the new vault is
stored, so a cancelled or failed prompt leaves the existing vault and key
untouched.

### Updates

Adding, renaming or deleting an account decrypts the vault, applies the change
and encrypts it again with the same CEK and a fresh random IV. The recipients
are unchanged. With random 96-bit IVs, NIST SP 800-38D limits one key to 2^32
encryptions, far above any realistic number of edits.

## Backup files

A backup is a JWE with a single `PBES2-HS512+A256KW` recipient
(PBKDF2-HMAC-SHA-512, 16-byte random `p2s`, `p2c` = 10 000) and a fresh CEK.
The app decrypts every backup it creates with its code before handing the file
over, so a backup that cannot be restored is never saved.

The password is a **backup code generated by the app**, never chosen by the
user:

- 26 random base32 characters (130 bits from the CSPRNG), followed by 2 check
  characters: the first 2 base32 characters of SHA-256 of the random part. The
  checksum catches most typos before any decryption attempt.
- Shown once, in groups of 4: `ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23`.
- The PBES2 password is the UTF-8 encoding of the 28 characters, uppercase,
  without separators. When typed back, case and separators are ignored and the
  digits 0, 1 and 8 are read as O, I and B.

Rationale:

- ANSSI's rule *RègleSecretFaibleEntropie* (Guide des mécanismes
  cryptographiques v3.00) forbids exposing a low-entropy secret to offline
  exhaustive search. A backup file is exactly that exposure, so the secret is
  generated with 130 bits of entropy instead of being chosen by the user.
- With such a secret, the PBKDF2 iteration count does not carry the security.
  10 000 is the default upper limit of panva/jose and stays under jwcrypto's
  16 384, so standard tools decrypt backups without extra options.
- PBKDF2 is the password-based mechanism ANSSI recommends (Guide de sélection
  d'algorithmes cryptographiques, 2021, R15); SHA-512, AES-256 and GCM match
  the same guides.

## Decrypting without the app

Zero-dependency Node.js script in this repository:

```sh
node tools/decrypt-backup.mjs lst-auth-2026-12-14.totp-backup.json
```

Python with [jwcrypto](https://pypi.org/project/jwcrypto/):

```python
import json
from jwcrypto import jwe, jwk

code = "ABCDEFGHIJKLMNOPQRSTUVWXYZ23"  # without dashes
token = jwe.JWE()
token.deserialize(open("backup.json").read(), key=jwk.JWK(kty="oct", k=jwk.base64url_encode(code.encode())))
print(json.loads(token.payload))
```

JavaScript with [jose](https://github.com/panva/jose), which requires PBES2 to be
allowed explicitly:

```js
await jose.generalDecrypt(backup, new TextEncoder().encode(code), {
  keyManagementAlgorithms: ["PBES2-HS512+A256KW"],
});
```

## Prior art

The idea of one content key with several wrapped copies is common (LUKS key
slots, password managers). The Aegis authenticator documents a similar design
for its vault; this format was written independently from the JOSE RFCs and
shares no code or text with Aegis.
