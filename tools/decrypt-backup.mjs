#!/usr/bin/env node
// Decrypts an LST Auth backup file without the app and prints one otpauth://
// URI per account. No dependency: Node.js 20+ and its built-in WebCrypto.
//
//   node tools/decrypt-backup.mjs lst-auth-2026-12-14.totp-backup.json
//
// The backup code is read from the terminal (or from stdin when piped).
// The file format is documented in docs/vault-format.md; any JOSE library
// supporting PBES2-HS512+A256KW and A256GCM can decrypt it as well.

import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";

const { subtle } = globalThis.crypto;

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function b64url(value) {
  return new Uint8Array(Buffer.from(value, "base64url"));
}

async function readCode() {
  let code;
  if (process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    code = await rl.question("Backup code: ");
    rl.close();
  } else {
    code = readFileSync(0, "utf8");
  }
  // Same normalization as the app: case, separators, look-alike digits.
  return code.toUpperCase().replace(/[\s-]/g, "").replace(/0/g, "O").replace(/1/g, "I").replace(/8/g, "B");
}

const [path] = process.argv.slice(2);
if (!path) fail("Usage: node tools/decrypt-backup.mjs <backup file>");

const jwe = JSON.parse(readFileSync(path, "utf8"));
const header = JSON.parse(Buffer.from(jwe.protected, "base64url").toString("utf8"));
if (header.enc !== "A256GCM") fail(`Unsupported enc: ${header.enc}`);
const recipient = jwe.recipients?.find((r) => r.header?.alg === "PBES2-HS512+A256KW");
if (!recipient) fail("No PBES2-HS512+A256KW recipient in this file");
const { p2s, p2c } = recipient.header;
if (!Number.isInteger(p2c) || p2c < 1000 || p2c > 10000) fail("Unexpected PBES2 iteration count");

const code = await readCode();

// RFC 7518 section 4.8: salt = UTF8(alg) || 0x00 || p2s
const salt = Buffer.concat([Buffer.from("PBES2-HS512+A256KW"), Buffer.from([0]), b64url(p2s)]);
const password = await subtle.importKey("raw", Buffer.from(code), "PBKDF2", false, ["deriveKey"]);
const kek = await subtle.deriveKey(
  { name: "PBKDF2", hash: "SHA-512", salt, iterations: p2c },
  password,
  { name: "AES-KW", length: 256 },
  false,
  ["unwrapKey"],
);

let cek;
try {
  cek = await subtle.unwrapKey("raw", b64url(recipient.encrypted_key), kek, "AES-KW", "AES-GCM", false, ["decrypt"]);
} catch {
  fail("Wrong backup code");
}

const plaintext = await subtle.decrypt(
  { name: "AES-GCM", iv: b64url(jwe.iv), additionalData: Buffer.from(jwe.protected, "ascii"), tagLength: 128 },
  cek,
  Buffer.concat([b64url(jwe.ciphertext), b64url(jwe.tag)]),
);
const payload = JSON.parse(Buffer.from(plaintext).toString("utf8"));
for (const entry of payload.entries) process.stdout.write(`${entry.uri}\n`);
