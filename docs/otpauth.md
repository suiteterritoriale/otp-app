# otpauth URI handling

There is no adopted standard for `otpauth://` URIs. We follow
[draft-andesco-otpauth-uri-01](https://www.ietf.org/archive/id/draft-andesco-otpauth-uri-01.html)
for parsing, and Google's
[Key Uri Format](https://github.com/google/google-authenticator/wiki/Key-Uri-Format)
for what services produce in practice. Code: `src/core/otpauth.ts`, tests:
`src/core/otpauth.test.ts`.

## Parsing rules

- Scheme, type (`totp`, `hotp`), parameter names and algorithm names are case
  insensitive.
- The label is split at the first `:` or `%3A`. A colon left in either part
  after percent-decoding rejects the URI, and so does a colon in the `issuer`
  parameter (Key Uri Format: neither may contain one).
- Service and account names: at most 256 UTF-8 bytes each, no control
  characters, no bidirectional overrides or isolates (they can make another
  name look like "GitHub"), no lone surrogates. This keeps every stored URI
  under the 4 096 character limit.
- A known parameter (`secret`, `issuer`, `algorithm`, `digits`, `period`,
  `counter`, `encoder`) present twice rejects the URI. Unknown parameters
  (`image`, ...) are ignored.
- The `issuer` parameter wins over the label prefix when both exist and differ.
- `secret` is base32. Lowercase, spaces, dashes and `=` padding are accepted
  because real services emit them; any other character or an impossible length
  rejects it. Non-zero trailing bits are dropped, as Google Authenticator and
  pyotp do: generators that pick random characters produce them.
- `algorithm`: `SHA1` (default, also for an empty value), `SHA256`, `SHA512`.
  The `SHA-256` and `SHA_256` spellings are accepted.
- `digits`: 6 (default), 7 or 8.
- `period`: TOTP only, default 30, a decimal integer from 1 to 86 400.
- `counter`: required for HOTP, a decimal integer.
- Steam Guard: an issuer `Steam` (as FreeOTP and Yubico Authenticator read
  it) or `encoder=steam` (pyotp) makes a Steam account: 30 second SHA-1 TOTP
  written as 5 characters from `23456789BCDFGHJKMNPQRTVWXY`, least significant
  first. Its other parameters are ignored, an HOTP Steam URI is rejected.
  Exports write `encoder=steam`. Steam accounts cannot go into Google
  Authenticator transfer QR codes. Test vectors come from pyotp.
- Service and account names that are not valid UTF-8 once percent-decoded
  (`Soci%E9t%E9`, from sites still on ISO-8859-1) are read as ISO-8859-1. A
  malformed escape is still refused, and so are the ISO-8859-1 control
  characters through the name checks.
- Percent-decoding follows RFC 3986: `+` is a literal plus, not a space. One
  exception: when the issuer parameter with `+` read as spaces equals the label
  prefix (`ACME%20Co:alice?issuer=ACME+Co`), the service form-encoded it, and
  the label prefix is used.
- URIs longer than 4 096 characters and fragments (`#`) are rejected.
- Every URI is shown to the user (service, account, type, algorithm, digits,
  period) before it is saved.

## Deviations from the draft

| Draft | This app | Why |
| --- | --- | --- |
| Consumers MAY reject secrets under 128 bits | Accept any non-empty secret | The secret length is the issuing service's choice; refusing a short one only locks the user out. Example: the [Authlib documentation](https://otp.authlib.org/recipes/) uses a 6-byte secret. |
| HOTP counter up to 2^64 - 1 | Up to 2^53 - 2 | JavaScript safe integer range, minus one so the next value can be stored. No real counter gets close. |
| Period: any integer > 0 | Capped at 86 400 | Larger values are almost certainly mistakes. |

## Google Authenticator migration

`otpauth-migration://offline?data=...` QR codes carry a protobuf
`MigrationPayload` (schema in `src/core/google-migration.ts`). The decoder is a
minimal hand-written protobuf reader (`src/core/protobuf.ts`) that only accepts
varint, length-delimited, fixed32 and fixed64 wire types and caps varints at
2^53 - 1. An account the app cannot use (`MD5`, unknown OTP type, invalid
name...) is skipped and counted, the others in the same QR code are kept; the
confirmation screen says how many were skipped. A missing type (proto3 zero
value) is read as TOTP. Spaces in `data` are read as `+`, which form decoding
may have replaced. Multi-QR transfers are reassembled by `batch_index` in the
scanner; a code with another `batch_id` or `batch_size` starts a new transfer,
and a `batch_index` outside `batch_size` rejects the code.

On export, accounts that Google Authenticator cannot represent (period other
than 30 s, 7 digits) are left out and the UI says how many; they can still be
transferred one by one as plain otpauth QR codes.
