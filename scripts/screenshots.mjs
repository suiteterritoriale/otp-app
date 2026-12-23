#!/usr/bin/env node
// Captures the main screens of the app, in French and English, for the README
// and the store listings. Drives a headless Chrome or Chromium, see
// scripts/lib/browser.mjs.
//
//   node scripts/screenshots.mjs                      # README shots (docs/screenshots)
//   node scripts/screenshots.mjs --store              # App Store and Play shots (screenshots/)
//   node scripts/screenshots.mjs --url https://auth.example.gouv.fr --store
//
// Options:
//   --url <url>         capture a running instance instead of building and serving dist/
//   --store             store profiles instead of the README one
//   --profiles a,b      explicit profile list (see PROFILES), e.g. "desktop"
//   --langs fr,en       languages (default: fr,en)
//   --out <dir>         output directory
//   --no-build          serve the existing dist/ without rebuilding
//
// Every profile gets fresh storage, a virtual passkey and a frozen clock, so
// the same build always gives the same images. Demo accounts are fictitious.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { launchBrowser, openPage, startApp, wait } from "./lib/browser.mjs";

const PROFILES = {
  readme: { width: 390, height: 844, scale: 2, mobile: true, format: "png" },
  desktop: { width: 1280, height: 800, scale: 1, mobile: false, format: "png" },
  "ios-6.9": { width: 440, height: 956, scale: 3, mobile: true, format: "jpeg" }, // 1320x2868
  "ios-6.5": { width: 428, height: 926, scale: 3, mobile: true, format: "jpeg" }, // 1284x2778
  "ios-6.1": { width: 402, height: 874, scale: 3, mobile: true, format: "jpeg" }, // 1206x2622
  "ipad-13": { width: 1032, height: 1376, scale: 2, mobile: true, format: "jpeg" }, // 2064x2752
  "android-phone": { width: 360, height: 640, scale: 3, mobile: true, format: "jpeg" }, // 1080x1920
  "android-tablet": { width: 900, height: 1600, scale: 2, mobile: true, format: "jpeg" }, // 1800x3200
};
// No ipad-13: the iOS app is iPhone only for now (TARGETED_DEVICE_FAMILY).
const STORE_PROFILES = ["ios-6.9", "ios-6.5", "ios-6.1", "android-phone", "android-tablet"];

// 2026-12-15 09:00:08 UTC: 22 seconds left on 30 second codes.
const FROZEN_TIME = Date.UTC(2026, 11, 15, 9, 0, 8);

const DEMO_ACCOUNTS = [
  ["ProConnect", "camille.martin@mairie-exemple.fr", "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"],
  ["Messagerie", "c.martin@mairie-exemple.fr", "KRUGKIDROVUWG2ZAMJZG653OEBTG66BA"],
  ["Fichiers", "camille.martin", "MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U"],
  ["Mairie de Saint-Exemple", "agent-accueil", "ONSWG4TFORZWQ2LOM5ZWS3TFNVSWC3TU"],
  ["Portail RH", "cmartin", "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"],
  ["GitHub", "camille-martin", "MZXW6YTBOI2DCMRTGQ2DCMRTGQ2DCMRT"],
];

const { values: args } = parseArgs({
  options: {
    url: { type: "string" },
    store: { type: "boolean", default: false },
    profiles: { type: "string" },
    langs: { type: "string", default: "fr,en" },
    out: { type: "string" },
    "no-build": { type: "boolean", default: false },
  },
});

const profileNames = args.profiles ? args.profiles.split(",") : args.store ? STORE_PROFILES : ["readme"];
for (const name of profileNames) {
  if (!PROFILES[name]) throw new Error(`Unknown profile ${name}, expected one of ${Object.keys(PROFILES).join(", ")}`);
}
const langs = args.langs.split(",");
// Only the README images are committed (docs/), the rest goes to the ignored
// screenshots/ folder.
const outDir = args.out ?? (profileNames.every((name) => name === "readme") ? "docs/screenshots" : "screenshots");

async function captureLanguage(cdp, baseUrl, lang, profileName) {
  const profile = PROFILES[profileName];
  const dir = join(outDir, lang, profileName);
  mkdirSync(dir, { recursive: true });
  const page = await openPage(cdp, { ...profile, frozenTime: FROZEN_TIME });
  const extension = profile.format === "jpeg" ? "jpg" : "png";
  const shot = (name) => page.capture(join(dir, `${name}.${extension}`), profile.format);
  const app = (hash = "") => `${baseUrl}/${hash ? `#${hash}` : ""}`;

  await page.navigate(app());
  await page.run(`await until('[data-testid="setup-start"]');`);
  const htmlLang = await page.evaluate("document.documentElement.lang");
  if (htmlLang !== lang) throw new Error(`Expected the app in "${lang}", got "${htmlLang}"`);
  await shot("01-welcome");

  // Create the vault, protected by the virtual passkey.
  await page.run(`
    (await until('[data-testid="setup-start"]')).click();
    await until('[data-testid="add-account"]', 10000);
  `);
  await wait(500);
  await shot("02-first-run");

  const uris = DEMO_ACCOUNTS.map(
    ([issuer, account, secret]) =>
      `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`,
  ).join("\n");
  await page.navigate(app("/add/link"));
  await page.run(`
    setValue(await until('[data-testid="link-input"]'), ${JSON.stringify(uris)});
    await wait(100);
    (await until('[data-testid="link-submit"]')).click();
    (await until('[data-testid="confirm-add"]')).click();
    await until('button.account-row');
  `);
  await page.navigate(app("/"));
  // The backup reminder is covered by its own screenshot below.
  await page.run(`(await until('[data-testid="backup-later"]')).click(); await until('button.account-row');`);
  await shot("03-accounts");

  await page.run(`(await until('[data-testid="add-account"]')).click(); await until('dialog[open] .list-item');`);
  await shot("04-add");

  await page.navigate(app("/"));
  await page.run(`(await until('.account-more')).click(); await until('.account-hero');`);
  await shot("05-account");

  await page.navigate(app("/export"));
  await page.run(`await until('.list-item');`);
  await shot("06-export");

  await page.navigate(app("/settings"));
  await page.run(`await until('.list-item');`);
  await shot("07-settings");

  await page.navigate(app("/"));
  await page.run(`await until('button.account-row');`);
  await shot("08-backup-reminder");
}

const app = await startApp({ url: args.url, build: !args["no-build"] });
try {
  for (const lang of langs) {
    const { cdp, close } = await launchBrowser(lang);
    try {
      for (const profileName of profileNames) {
        process.stdout.write(`${lang} ${profileName}... `);
        await captureLanguage(cdp, app.baseUrl, lang, profileName);
        process.stdout.write("done\n");
      }
      cdp.close();
    } finally {
      await close();
    }
  }
  process.stdout.write(`Screenshots written to ${outDir}/\n`);
} finally {
  app.stop();
}
