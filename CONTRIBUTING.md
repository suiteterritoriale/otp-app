# Contributing

Thanks for your interest in LST Auth.

## Before opening a pull request

* Run `make check` (lint, types, tests with coverage, `npm audit`) and
  `make e2e` (end-to-end tests in headless Chrome).
* `src/core` must stay at 100% line and branch coverage: CI fails otherwise.
  Cover new code with tests rather than ignore comments. Parsers of
  untrusted input (QR codes, files, URIs) also get a property-based test
  (fast-check) that feeds them arbitrary input.
* The end-to-end tests (`scripts/e2e.mjs`) use a virtual WebAuthn
  authenticator, so passkey flows run without a real device.
* Any change to the vault or backup format updates
  [docs/vault-format.md](docs/vault-format.md) and keeps old files readable.
* New dependencies need a strong reason: the app avoids them on purpose.
  Versions are exact and must have been public for at least 7 days.
* No network request, analytics or remote resource may be added: the app is
  offline by design.

## Code from other authenticators

This project is MIT licensed. Code can only be copied from projects with a
compatible license (MIT, BSD, ISC, Apache-2.0 with its NOTICE). Aegis, 2FAS,
Ente Auth, Proton Authenticator, Bitwarden Authenticator and Stratum are GPL or
AGPL: read their documentation for ideas, do not copy their code.

## Security issues

See [SECURITY.md](SECURITY.md).
