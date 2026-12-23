#!/usr/bin/env node
// Fails when the built app carries development settings. Run after
// `make mobile-build`, before building a release (CI runs it too).

import { existsSync, readFileSync } from "node:fs";
import { appVersion, buildNumber } from "./lib/app-version.mjs";

const errors = [];

const html = readFileSync("dist/index.html", "utf8");
if (!html.includes('http-equiv="Content-Security-Policy"')) {
  errors.push("dist/index.html has no Content-Security-Policy");
}
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) {
  errors.push("dist/index.html contains an inline script");
}

for (const path of ["android/app/src/main/assets/capacitor.config.json", "ios/App/App/capacitor.config.json"]) {
  if (!existsSync(path)) {
    errors.push(`${path} is missing: run make mobile-build`);
    continue;
  }
  const config = JSON.parse(readFileSync(path, "utf8"));
  if (config.server?.url) errors.push(`${path}: server.url is set (dev server)`);
  if (config.server?.cleartext) errors.push(`${path}: cleartext traffic is allowed`);
  if (config.android?.webContentsDebuggingEnabled !== false) {
    errors.push(`${path}: android.webContentsDebuggingEnabled must be false`);
  }
  if (config.ios?.webContentsDebuggingEnabled !== false) {
    errors.push(`${path}: ios.webContentsDebuggingEnabled must be false`);
  }
  if (config.plugins?.CapacitorHttp?.enabled !== false || config.plugins?.CapacitorCookies?.enabled !== false) {
    errors.push(`${path}: CapacitorHttp and CapacitorCookies must be disabled`);
  }
}

// Identity.xcconfig is written by scripts/ios-config.mjs: a stale one would
// archive under another bundle ID than the one synced, or with the version or
// build number of an earlier commit.
const iosConfigPath = "ios/App/App/capacitor.config.json";
const xcconfigPath = "ios/App/App/Identity.xcconfig";
if (!existsSync(xcconfigPath)) {
  errors.push(`${xcconfigPath} is missing: run make mobile-build`);
} else if (existsSync(iosConfigPath)) {
  const xcconfig = readFileSync(xcconfigPath, "utf8").split("\n");
  const expected = {
    PRODUCT_BUNDLE_IDENTIFIER: JSON.parse(readFileSync(iosConfigPath, "utf8")).appId,
    MARKETING_VERSION: appVersion(),
    CURRENT_PROJECT_VERSION: buildNumber(),
  };
  for (const [setting, value] of Object.entries(expected)) {
    if (!xcconfig.includes(`${setting} = ${value}`)) {
      errors.push(`${xcconfigPath}: ${setting} is not ${value}: run make mobile-build`);
    }
  }
}

// Set in the project, they would override Identity.xcconfig.
const xcodeProjectPath = "ios/App/App.xcodeproj/project.pbxproj";
const xcodeProject = readFileSync(xcodeProjectPath, "utf8");
for (const setting of ["PRODUCT_BUNDLE_IDENTIFIER", "MARKETING_VERSION", "CURRENT_PROJECT_VERSION"]) {
  if (xcodeProject.includes(`${setting} = `)) {
    errors.push(`${xcodeProjectPath} sets ${setting}, which overrides ${xcconfigPath}: remove it`);
  }
}

const manifest = readFileSync("android/app/src/main/AndroidManifest.xml", "utf8");
for (const forbidden of ["android.permission.INTERNET", 'android:allowBackup="true"', 'usesCleartextTraffic="true"']) {
  if (manifest.includes(forbidden)) errors.push(`AndroidManifest.xml contains ${forbidden}`);
}

if (errors.length > 0) {
  process.stderr.write(`Release configuration check failed:\n- ${errors.join("\n- ")}\n`);
  process.exit(1);
}
process.stdout.write("Release configuration OK\n");
