// Desktop app (Electron) build, see docs/desktop.md. Runs on the host; the
// web bundle (dist/) comes from `npm run build`.
//
//   node scripts/desktop.mjs native [--arch x64|arm64]   key store addon (macOS, Windows)
//   node scripts/desktop.mjs stage                       compile the main process, assemble the app
//   node scripts/desktop.mjs run [-- <electron args>]    stage, then start it with the development Electron
//   node scripts/desktop.mjs package [--arch x64|arm64]  stage, package, flip fuses, sign when configured

import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const ROOT = resolve(import.meta.dirname, "..");
const BUILD = join(ROOT, "build", "desktop");
const APP = join(BUILD, "app");
const APP_ID = "fr.gouv.anct.suite.totp";
const PRODUCT_NAME = "LST Auth";
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const electronVersion = JSON.parse(readFileSync(join(ROOT, "node_modules/electron/package.json"), "utf8")).version;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { arch: { type: "string", default: process.arch } },
});
const [command, ...rest] = positionals;
const arch = values.arch;

function run(file, args, options = {}) {
  const result = spawnSync(file, args, { stdio: "inherit", cwd: ROOT, ...options });
  if (result.status !== 0) {
    throw new Error(`${file} ${args.join(" ")} failed (${result.error?.message ?? `exit ${result.status}`})`);
  }
}

/** Where the addon for this OS and architecture is built. */
function nativeOutput(platform = process.platform, targetArch = arch) {
  // One universal binary on macOS, for the universal app.
  return join(BUILD, "native", `${platform}-${platform === "darwin" ? "universal" : targetArch}`, "lst_native.node");
}

// ---- Native addon -------------------------------------------------------------

function buildNative() {
  const headers = join(ROOT, "node_modules/node-api-headers");
  const output = nativeOutput();
  mkdirSync(join(output, ".."), { recursive: true });
  if (process.platform === "darwin") {
    run("clang", [
      "-bundle",
      "-undefined",
      "dynamic_lookup",
      "-fobjc-arc",
      "-O2",
      "-Wall",
      "-Wextra",
      "-arch",
      "arm64",
      "-arch",
      "x86_64",
      "-mmacosx-version-min=12.0",
      "-DNAPI_VERSION=8",
      "-I",
      join(headers, "include"),
      "desktop/native/darwin.m",
      "-framework",
      "Foundation",
      "-framework",
      "AppKit",
      "-framework",
      "Security",
      "-framework",
      "LocalAuthentication",
      "-o",
      output,
    ]);
  } else if (process.platform === "win32") {
    const machine = { x64: "x64", arm64: "arm64" }[arch];
    if (!machine) throw new Error(`Unsupported Windows architecture: ${arch}`);
    const vswhere = join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
    const found = spawnSync(vswhere, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8" });
    const installation = found.stdout?.trim();
    if (!installation) throw new Error("Visual Studio with the C++ tools not found (vswhere)");
    const vcvars = join(installation, "VC", "Auxiliary", "Build", "vcvarsall.bat");
    const host = process.arch === "arm64" ? "arm64" : "x64";
    const environment = host === machine ? machine : `${host}_${machine}`;
    // Run in the output directory: the object files land there.
    const commands = [
      `call "${vcvars}" ${environment}`,
      `lib /nologo /def:"${join(headers, "def", "node_api.def")}" /out:node_api.lib /machine:${machine}`,
      `cl /nologo /LD /O2 /EHsc /std:c++20 /permissive- /W4 /DNAPI_VERSION=8 /I"${join(headers, "include")}" "${join(ROOT, "desktop", "native", "win32.cpp")}" /Fe:lst_native.node /link node_api.lib delayimp.lib windowsapp.lib user32.lib /DELAYLOAD:node.exe`,
    ];
    run("cmd.exe", ["/d", "/s", "/c", commands.join(" && ")], {
      cwd: join(output, ".."),
      windowsVerbatimArguments: true,
    });
  } else {
    console.log("No native addon on Linux: the OS offers no key store with user verification.");
    return;
  }
  console.log(`Built ${output}`);
}

// ---- App directory --------------------------------------------------------------

function stage() {
  if (!existsSync(join(ROOT, "dist", "index.html"))) throw new Error("dist/ is missing: run `npm run build` first");
  rmSync(APP, { recursive: true, force: true });
  run(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", "desktop"]);
  cpSync(join(ROOT, "dist"), join(APP, "renderer"), { recursive: true });
  copyFileSync(join(ROOT, "desktop/icons/icon.png"), join(APP, "icon.png"));
  // No dependency: the main process only uses Electron and Node built-ins.
  writeFileSync(
    join(APP, "package.json"),
    `${JSON.stringify(
      {
        name: "lst-auth",
        productName: PRODUCT_NAME,
        version: pkg.version,
        description: "Two-factor authentication codes",
        license: pkg.license,
        author: "Agence nationale de la cohésion des territoires",
        private: true,
        type: "module",
        main: "main.js",
      },
      null,
      2,
    )}\n`,
  );
  const addon = nativeOutput();
  if (existsSync(addon)) {
    mkdirSync(join(APP, "native"));
    copyFileSync(addon, join(APP, "native", "lst_native.node"));
  } else if (process.platform !== "linux") {
    console.warn(`No native addon at ${addon}: the device protection will be unavailable.`);
  }
}

/** Installs the development Electron binary, checked against electron/checksums.json. */
function ensureElectron() {
  run(process.execPath, [join(ROOT, "node_modules/electron/install.js")]);
  return join(ROOT, "node_modules/electron/dist", readFileSync(join(ROOT, "node_modules/electron/path.txt"), "utf8"));
}

// ---- Packaging -------------------------------------------------------------------

/** Downloads the Electron zips into `dir`, verified against electron/checksums.json. */
async function downloadElectron(dir, platform, archs) {
  const { downloadArtifact } = await import("@electron/get");
  const checksums = JSON.parse(readFileSync(join(ROOT, "node_modules/electron/checksums.json"), "utf8"));
  mkdirSync(dir, { recursive: true });
  for (const target of archs) {
    const zip = await downloadArtifact({ version: electronVersion, artifactName: "electron", platform, arch: target, checksums });
    copyFileSync(zip, join(dir, `electron-v${electronVersion}-${platform}-${target}.zip`));
  }
}

const MAC_CAMERA_USAGE = {
  en: "The camera is only used to scan the QR codes of your accounts.",
  fr: "La caméra sert uniquement à scanner les QR codes de vos comptes.",
};

// Fuses are compiled into the Electron binary and covered by the signature.
async function flipFuses(executable) {
  const { flipFuses: flip, FuseVersion, FuseV1Options } = await import("@electron/fuses");
  await flip(executable, {
    version: FuseVersion.V1,
    strictlyRequireAllFuses: true,
    resetAdHocDarwinSignature: process.platform === "darwin",
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    [FuseV1Options.WasmTrapHandlers]: true,
  });
}

function macEntitlements(teamId) {
  const plist = (entries) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${entries}</dict>\n</plist>\n`;
  // V8 needs JIT under the hardened runtime; the camera is for the QR scanner.
  const common = "  <key>com.apple.security.cs.allow-jit</key>\n  <true/>\n  <key>com.apple.security.device.camera</key>\n  <true/>\n";
  // The data protection Keychain needs the app identity, authorized by the
  // provisioning profile.
  const identity =
    `  <key>com.apple.application-identifier</key>\n  <string>${teamId}.${APP_ID}</string>\n` +
    `  <key>com.apple.developer.team-identifier</key>\n  <string>${teamId}</string>\n` +
    `  <key>keychain-access-groups</key>\n  <array>\n    <string>${teamId}.${APP_ID}</string>\n  </array>\n`;
  const main = join(BUILD, "entitlements.plist");
  const inherit = join(BUILD, "entitlements.inherit.plist");
  writeFileSync(main, plist(common + identity));
  writeFileSync(inherit, plist(common));
  return { main, inherit };
}

async function signMac(appPath) {
  const identity = process.env.APPLE_SIGN_IDENTITY;
  if (!identity) {
    console.warn("APPLE_SIGN_IDENTITY not set: the app is not signed, the device protection cannot work.");
    return;
  }
  const teamId = process.env.APPLE_TEAM_ID;
  const provisioningProfile = process.env.APPLE_PROVISIONING_PROFILE;
  if (!teamId || !provisioningProfile) throw new Error("APPLE_TEAM_ID and APPLE_PROVISIONING_PROFILE are required to sign");
  const entitlements = macEntitlements(teamId);
  const { signAsync } = await import("@electron/osx-sign");
  await signAsync({
    app: appPath,
    identity,
    platform: "darwin",
    provisioningProfile,
    preAutoEntitlements: false,
    optionsForFile: (file) => ({
      hardenedRuntime: true,
      entitlements: file === appPath ? entitlements.main : entitlements.inherit,
    }),
  });
  if (process.env.APPLE_API_KEY) {
    const { notarize } = await import("@electron/notarize");
    await notarize({
      appPath,
      appleApiKey: process.env.APPLE_API_KEY,
      appleApiKeyId: process.env.APPLE_API_KEY_ID,
      appleApiIssuer: process.env.APPLE_API_ISSUER,
    });
  } else {
    console.warn("APPLE_API_KEY not set: the app is signed but not notarized.");
  }
}

async function signWindows(appDirectory) {
  const certificateFile = process.env.WINDOWS_CERTIFICATE_FILE;
  const signWithParams = process.env.WINDOWS_SIGN_WITH_PARAMS;
  if (!certificateFile && !signWithParams) {
    console.warn("WINDOWS_CERTIFICATE_FILE or WINDOWS_SIGN_WITH_PARAMS not set: the app is not signed.");
    return;
  }
  const { sign } = await import("@electron/windows-sign");
  await sign({
    appDirectory,
    ...(certificateFile
      ? { certificateFile, certificatePassword: process.env.WINDOWS_CERTIFICATE_PASSWORD }
      : { signWithParams }),
    timestampServer: process.env.WINDOWS_TIMESTAMP_SERVER ?? "http://timestamp.digicert.com",
  });
}

async function packageApp() {
  stage();
  if (process.platform !== "linux" && !existsSync(join(APP, "native", "lst_native.node"))) {
    throw new Error("The native addon is required to package: run `node scripts/desktop.mjs native` first");
  }
  const platform = process.platform;
  const archs = platform === "darwin" ? ["x64", "arm64"] : [arch];
  const zips = join(BUILD, "electron-zips");
  await downloadElectron(zips, platform, archs);

  const { packager } = await import("@electron/packager");
  const outputs = await packager({
    dir: APP,
    out: join(BUILD, "out"),
    name: PRODUCT_NAME,
    executableName: platform === "linux" ? "lst-auth" : PRODUCT_NAME,
    platform,
    arch: platform === "darwin" ? "universal" : arch,
    electronVersion,
    electronZipDir: zips,
    asar: { unpack: "**/*.node" },
    prune: false,
    junk: true,
    overwrite: true,
    quiet: true,
    icon: join(ROOT, "desktop/icons/icon"),
    appBundleId: APP_ID,
    appCategoryType: "public.app-category.productivity",
    appCopyright: "Agence nationale de la cohésion des territoires",
    darwinDarkModeSupport: false,
    extendInfo: { NSCameraUsageDescription: MAC_CAMERA_USAGE.en, CFBundleLocalizations: ["en", "fr"] },
    win32metadata: { CompanyName: "ANCT", FileDescription: PRODUCT_NAME, ProductName: PRODUCT_NAME },
  });

  for (const output of outputs) {
    if (platform === "darwin") {
      const appPath = join(output, `${PRODUCT_NAME}.app`);
      for (const [language, text] of Object.entries(MAC_CAMERA_USAGE)) {
        const dir = join(appPath, "Contents", "Resources", `${language}.lproj`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "InfoPlist.strings"), `"NSCameraUsageDescription" = ${JSON.stringify(text)};\n`);
      }
      await flipFuses(appPath);
      await signMac(appPath);
    } else if (platform === "win32") {
      await flipFuses(join(output, `${PRODUCT_NAME}.exe`));
      await signWindows(output);
    } else {
      await flipFuses(join(output, "lst-auth"));
    }
    console.log(`Packaged ${output}`);
  }
}

// ---- Commands ---------------------------------------------------------------------

try {
  switch (command) {
    case "native":
      buildNative();
      break;
    case "stage":
      stage();
      break;
    case "run": {
      const electron = ensureElectron();
      stage();
      run(electron, [APP, ...rest]);
      break;
    }
    case "package":
      await packageApp();
      break;
    default:
      console.error("Usage: node scripts/desktop.mjs native|stage|run|package [--arch x64|arm64]");
      process.exit(2);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
