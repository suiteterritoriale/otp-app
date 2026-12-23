# Web version

The web version is a static build served by [Caddy](https://caddyserver.com/),
packaged like the suiteterritoriale/messages frontend: a multi-stage
`Dockerfile` builds `dist/` with Node, then copies it with checksum-verified
Caddy and lprobe binaries into a distroless `nonroot` image.

```shellscript
make web          # build and run the production image on http://localhost:8952
make web-image    # build it only, tagged lst-auth-web
docker run --rm -p 8080:8080 --read-only --cap-drop ALL lst-auth-web
```

`PRIVACY_POLICY_URL` and `LEGAL_NOTICE_URL` add links to the publisher's
privacy policy and legal notice in the settings. They are read at build time:
from `.env` with `make web`, or with `--build-arg PRIVACY_POLICY_URL=https://…`
with `docker build` (`make web-image` passes none).

The container listens on port 8080 (`PORT`), serves `/__lbheartbeat__` for
health checks and runs as a non-root user with a read-only filesystem.

## Caddy configuration

`caddy/Caddyfile`:

* Security headers on every response: the full Content-Security-Policy
  (including `frame-ancestors 'none'`, which the `<meta>` CSP in `index.html`
  cannot carry), HSTS, `X-Frame-Options`, `nosniff`, `no-referrer`,
  `Permissions-Policy` (camera and WebAuthn for this origin only), COOP, CORP.
  Keep the CSP in sync with `CONTENT_SECURITY_POLICY` in `vite.config.ts`.
* `/assets/*` is fingerprinted by Vite: cached forever. Everything else,
  `index.html` included, is `no-cache` so a deploy is picked up at once.
* No SPA fallback: the app uses hash routing, unknown paths return 404.
* No TLS, no admin API: TLS is terminated by the reverse proxy or load
  balancer in front.

## Hosting requirements

* HTTPS only (WebAuthn, WebCrypto and the camera require a secure context).
* A dedicated origin (its own subdomain): the vault lives in that origin's
  IndexedDB and passkeys are bound to its domain. Changing the domain later
  means users must restore from a backup.
* `.wasm` files must be served as `application/wasm` (Caddy does).

## Limits

Several tabs can be open on the app: a write only replaces the vault the tab
read (compare and swap under a Web Lock), and the other tabs lock and reload
when the vault changes, so a tab never overwrites another's changes.

Browsers may delete site data: Safari removes script-written storage of sites
not visited for 7 days, unless the app was added to the home screen. Users of
the web version must keep an encrypted backup; the app reminds them until all
accounts are in one.

The browser runs whatever code the server sends. A compromised host could ship
code that reads the vault once the user unlocks it. The mobile apps do not have
this exposure since their code is fixed at install time, see
[threat-model.md](threat-model.md).
