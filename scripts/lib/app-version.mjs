// Shared by scripts/ios-config.mjs and scripts/check-release-config.mjs: the
// version and build number of the mobile apps. android/app/build.gradle reads
// the same sources.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** Version shown to users, from package.json. */
export function appVersion() {
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  // The App Store takes no pre-release suffix.
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`The version in package.json must be three numbers, like 1.2.3: ${version}`);
  }
  return version;
}

/**
 * Number of commits. The Makefile passes it to the container, which has no
 * git. In CI, npm runs on the host.
 */
export function buildNumber() {
  const number =
    process.env.MOBILE_BUILD_NUMBER || execFileSync("git", ["rev-list", "--count", "HEAD"], { encoding: "utf8" }).trim();
  if (!/^[1-9][0-9]*$/.test(number)) {
    throw new Error(`The build number must be a positive integer: ${number}`);
  }
  return number;
}
