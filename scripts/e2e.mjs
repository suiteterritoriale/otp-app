#!/usr/bin/env node
// End-to-end tests of the web build in a headless Chrome or Chromium with a
// virtual WebAuthn authenticator (passkeys with the PRF extension). Runs in CI.
//
//   node scripts/e2e.mjs              # build, serve and test
//   node scripts/e2e.mjs --no-build   # test the existing dist/
//   node scripts/e2e.mjs --url <url>  # test a running instance

import { createHmac } from "node:crypto";
import { parseArgs } from "node:util";
import { launchBrowser, openPage, startApp, wait } from "./lib/browser.mjs";

const { values: args } = parseArgs({
  options: {
    url: { type: "string" },
    "no-build": { type: "boolean", default: false },
  },
});

// RFC 4226 / 6238 test secret "12345678901234567890".
const SECRET_BASE32 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const FROZEN_TIME = Date.UTC(2026, 11, 15, 9, 0, 8);

/** Independent HOTP implementation (node:crypto) to check the app's codes. */
function truncated(counter) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", "12345678901234567890").update(message).digest();
  const offset = mac[mac.length - 1] & 0xf;
  return mac.readUInt32BE(offset) & 0x7fffffff;
}

function referenceHotp(counter, digits) {
  return String(truncated(counter) % 10 ** digits).padStart(digits, "0");
}

function referenceSteam(counter) {
  const alphabet = "23456789BCDFGHJKMNPQRTVWXY";
  let value = truncated(counter);
  let code = "";
  for (let i = 0; i < 5; i++) {
    code += alphabet[value % 26];
    value = Math.floor(value / 26);
  }
  return code;
}

const spaced = (code) => code.split("").join(" ");
const results = [];
function check(label, ok, detail = "") {
  results.push(ok);
  process.stdout.write(`  ${ok ? "PASS" : "FAIL"} ${label}${ok || !detail ? "" : ` (${detail})`}\n`);
}

const LINKS = [
  `otpauth://totp/Example:alice?secret=${SECRET_BASE32}&issuer=Example&digits=8`,
  `otpauth://hotp/Counter:bob?secret=${SECRET_BASE32}&counter=0`,
  `otpauth://totp/Steam:carol?secret=${SECRET_BASE32}&issuer=Steam`,
].join("\\n");

// Enough of a backup file for the app to ask for its code; it cannot be decrypted.
const base64Url = (bytes) => Buffer.from(bytes).toString("base64url");
const BACKUP_FILE = JSON.stringify({
  protected: base64Url(JSON.stringify({ enc: "A256GCM", typ: "fr.gouv.anct.suite.totp.backup" })),
  recipients: [{ header: { alg: "PBES2-HS512+A256KW" }, encrypted_key: base64Url(new Uint8Array(40)) }],
  iv: base64Url(new Uint8Array(12)),
  ciphertext: base64Url(new Uint8Array(16)),
  tag: base64Url(new Uint8Array(16)),
});

async function addLinks(page, baseUrl, links = LINKS) {
  await page.navigate(`${baseUrl}/#/add/link`);
  await page.run(`
    setValue(await until('[data-testid="link-input"]'), "${links}");
    await wait(100);
    (await until('[data-testid="link-submit"]')).click();
    (await until('[data-testid="confirm-add"]')).click();
    // The confirmation screen has static rows too: wait for the list buttons.
    await until('button.account-row');
  `);
}

const accountLabels = (page) =>
  page.run(`return [...document.querySelectorAll('button.account-row')].map((e) => e.getAttribute('aria-label'));`);

const scenarios = {
  async "passkey vault: setup, codes, lock and unlock"(cdp, baseUrl) {
    const page = await openPage(cdp, { frozenTime: FROZEN_TIME });
    await page.navigate(`${baseUrl}/`);
    await page.run(`(await until('[data-testid="setup-start"]')).click(); await until('[data-testid="add-account"]', 10000);`);
    const slot = await page.run(`return JSON.parse(await idb("vault")).recipients[0].header;`);
    check("vault protected by a passkey (A256KW, PRF salt)", slot.kid === "passkey" && slot.alg === "A256KW" && Boolean(slot.prf_salt));

    await addLinks(page, baseUrl);
    const stored = await page.run(`return await idb("vault");`);
    check("vault stored encrypted (no secret or name in clear)", !/GEZDGNBV|alice|Example/.test(stored));

    // Sorted by name: Counter (HOTP), Example (TOTP), Steam.
    let labels = await accountLabels(page);
    const totpCode = referenceHotp(Math.floor(FROZEN_TIME / 1000 / 30), 8);
    check("TOTP code matches RFC 6238 at the frozen time", labels[1].includes(spaced(totpCode)), labels[1]);
    const steamCode = referenceSteam(Math.floor(FROZEN_TIME / 1000 / 30));
    check("Steam Guard code matches at the frozen time", labels[2]?.includes(spaced(steamCode)), labels[2]);

    await page.run(`document.querySelectorAll('button.account-row')[0].click(); await wait(800);`);
    labels = await accountLabels(page);
    check("first HOTP code is RFC 4226 counter 0", labels[0].includes(spaced(referenceHotp(0, 6))), labels[0]);

    await page.navigate(`${baseUrl}/`, { unlock: false });
    const locked = await page.run(`return Boolean(document.querySelector('[data-testid="unlock"]')) && !document.querySelector('button.account-row');`);
    check("locked after reload, no account visible", locked);

    await page.run(`document.querySelector('[data-testid="unlock"]').click(); await until('button.account-row', 8000);`);
    await page.run(`document.querySelectorAll('button.account-row')[0].click(); await wait(800);`);
    labels = await accountLabels(page);
    check("unlocked with the passkey, HOTP counter persisted (counter 1)", labels[0].includes(spaced(referenceHotp(1, 6))), labels[0]);
  },

  async "unprotected vault switched to a passkey"(cdp, baseUrl) {
    // A user who fails verification first, then succeeds.
    const page = await openPage(cdp, { userVerified: false });
    await page.navigate(`${baseUrl}/`);
    await page.run(`
      (await until('[data-testid="setup-unprotected"]')).click();
      (await until('[data-testid="setup-unprotected-accept"]')).click();
      await wait(100);
      (await until('[data-testid="setup-unprotected-confirm"]')).click();
      await until('[data-testid="add-account"]');
    `);
    await addLinks(page, baseUrl);
    await page.run(`document.querySelectorAll('button.account-row')[0].click(); await wait(800);`);
    const firstCode = (await accountLabels(page))[0];
    check("HOTP code used once before switching (counter 0)", firstCode.includes(spaced(referenceHotp(0, 6))), firstCode);
    const before = await page.run(`return { vault: await idb("vault"), key: Boolean(await idb("browser-kek")) };`);
    check("starts with a browser key", before.key && JSON.parse(before.vault).recipients[0].header.kid === "browser");

    await page.navigate(`${baseUrl}/#/settings`);
    await page.run(`(await until('[data-testid="protect-open"]')).click(); (await until('[data-testid="protect-confirm"]')).click(); await wait(2500);`);
    const afterFailure = await page.run(`return { vault: await idb("vault"), key: Boolean(await idb("browser-kek")), error: document.querySelector('dialog[open] [role=alert]')?.textContent ?? "" };`);
    check("refused verification leaves the vault and key untouched", afterFailure.vault === before.vault && afterFailure.key);
    check("refused verification shows an error", afterFailure.error.length > 0);

    // Chrome's virtual authenticator ignores setUserVerified for create():
    // a new, verifying authenticator stands for the successful retry.
    await page.replaceAuthenticator({ isUserVerified: true });
    await page.run(`(await until('[data-testid="protect-confirm"]')).click(); await wait(2500);`);
    const after = await page.run(`return { vault: await idb("vault"), key: await idb("browser-kek"), row: Boolean(document.querySelector('[data-testid="protect-open"]')) };`);
    const recipients = JSON.parse(after.vault).recipients;
    check("vault re-encrypted for the passkey only", recipients.length === 1 && recipients[0].header.kid === "passkey");
    check("browser key deleted", after.key === undefined);
    check("protect row hidden once protected", !after.row);

    await page.navigate(`${baseUrl}/`);
    await page.run(`await until('button.account-row', 8000); document.querySelectorAll('button.account-row')[0].click(); await wait(800);`);
    const labels = await accountLabels(page);
    check("accounts kept, HOTP counter carried over (counter 1)", labels.length === 3 && labels[0].includes(spaced(referenceHotp(1, 6))), labels[0]);
  },

  async "locks after 5 minutes without input"(cdp, baseUrl) {
    const page = await openPage(cdp);
    await page.navigate(`${baseUrl}/`);
    await page.run(`(await until('[data-testid="setup-start"]')).click(); await until('[data-testid="add-account"]', 10000);`);
    // Virtual time: the page's clock and timers jump 4, then 2 more minutes
    // ahead. Waiting happens in Node, page timers are paused in between.
    await page.send("Emulation.setVirtualTimePolicy", { policy: "advance", budget: 4 * 60 * 1000 });
    await wait(2000);
    const before = await page.evaluate(`Boolean(document.querySelector('[data-testid="add-account"]'))`);
    check("still unlocked after 4 minutes", before);
    await page.send("Emulation.setVirtualTimePolicy", { policy: "advance", budget: 2 * 60 * 1000 });
    await wait(2000);
    const after = await page.evaluate(`Boolean(document.querySelector('[data-testid="unlock"]'))`);
    check("locked after 6 minutes without input", after);
  },

  // iOS zooms into a focused field whose text is under 16px, and the app
  // cannot zoom back out.
  async "no text field makes iOS zoom"(cdp, baseUrl) {
    const page = await openPage(cdp);
    await page.navigate(`${baseUrl}/`);
    await page.run(`(await until('[data-testid="setup-start"]')).click(); await until('[data-testid="add-account"]', 10000);`);
    // The search field only shows up in a longer list.
    const links = Array.from({ length: 12 }, (_, i) => `otpauth://totp/Example:user${i}?secret=${SECRET_BASE32}&issuer=Example`);
    await addLinks(page, baseUrl, links.join("\\n"));
    const screens = {
      "account list": ["/", "", 1],
      "account details": ["/", `(await until('.account-more')).click(); await until('.account-hero'); clickText("Rename");`, 2],
      "pasted link": ["/add/link", "", 1],
      "manual entry": ["/add/manual", `(await until('button[aria-expanded="false"]')).click();`, 5],
      "backup import": ["/import", `chooseFile(${JSON.stringify(BACKUP_FILE)});`, 1],
      "delete all accounts": ["/settings", `await until('.list-item'); clickText("Delete all accounts");`, 1],
    };
    for (const [name, [path, open, expected]] of Object.entries(screens)) {
      await page.navigate(`${baseUrl}/#${path}`);
      const sizes = await page.run(`
        const clickText = (text) => [...document.querySelectorAll("button")].find((e) => e.textContent.includes(text)).click();
        const chooseFile = (content) => {
          const input = document.querySelector('input[type="file"]');
          const files = new DataTransfer();
          files.items.add(new File([content], "backup.json"));
          input.files = files.files;
          input.dispatchEvent(new Event("change", { bubbles: true }));
        };
        ${open}
        await wait(300);
        return [...document.querySelectorAll('textarea, select, input:not([type="file"], [type="radio"], [type="checkbox"])')]
          .map((e) => parseFloat(getComputedStyle(e).fontSize));
      `);
      check(`${name}: text of 16px or more`, sizes.length === expected && sizes.every((size) => size >= 16), `${expected} fields expected, sizes: ${sizes}`);
    }
  },

  async "two tabs never overwrite each other"(cdp, baseUrl) {
    const first = await openPage(cdp);
    await first.navigate(`${baseUrl}/`);
    await first.run(`
      (await until('[data-testid="setup-unprotected"]')).click();
      (await until('[data-testid="setup-unprotected-accept"]')).click();
      await wait(100);
      (await until('[data-testid="setup-unprotected-confirm"]')).click();
      await until('[data-testid="add-account"]');
    `);
    await addLinks(first, baseUrl);

    // Same browser profile: the second tab opens the same vault.
    const second = await openPage(cdp, { browserContextId: first.browserContextId });
    await second.navigate(`${baseUrl}/`);
    await second.run(`await until('button.account-row', 8000);`);

    // The first tab uses HOTP counter 0. The second one, opened before, must
    // not hand out counter 0 again nor write its outdated copy over it.
    await first.run(`document.querySelectorAll('button.account-row')[0].click(); await wait(800);`);
    await second.run(`
      await wait(500);
      (await until('button.account-row', 8000)).click();
      await wait(800);
    `);
    const secondLabel = (await accountLabels(second))[0];
    check("second tab gives the next HOTP code (counter 1)", secondLabel?.includes(spaced(referenceHotp(1, 6))), secondLabel);

    await first.navigate(`${baseUrl}/`);
    await first.run(`await until('button.account-row', 8000); document.querySelectorAll('button.account-row')[0].click(); await wait(800);`);
    const firstLabel = (await accountLabels(first))[0];
    check("stored counter kept both uses (counter 2)", firstLabel?.includes(spaced(referenceHotp(2, 6))), firstLabel);
  },
};

const app = await startApp({ url: args.url, build: !args["no-build"], port: 8961 });
const { cdp, close } = await launchBrowser("en");
try {
  for (const [name, scenario] of Object.entries(scenarios)) {
    process.stdout.write(`${name}\n`);
    try {
      await scenario(cdp, app.baseUrl);
    } catch (error) {
      check("scenario completed", false, error.message);
    }
  }
} finally {
  cdp.close();
  await close();
  app.stop();
}

const failed = results.filter((ok) => !ok).length;
process.stdout.write(`\n${results.length - failed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
