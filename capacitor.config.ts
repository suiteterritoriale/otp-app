import type { CapacitorConfig } from "@capacitor/cli";

// Dev-only hot reload: the WebView loads the Vite dev server instead of the
// bundled dist/. Must never be set for a release build, the
// check-release-config script and a gradle guard refuse it.
const devServerUrl = process.env.MOBILE_DEV_SERVER_URL;

// Identity of the app on the stores, set by whoever publishes it (see
// .env.example): an open source project ships no publisher's identifiers.
// `cap sync` writes them into capacitor.config.json, which the Android build
// reads; scripts/ios-config.mjs turns them into an xcconfig for Xcode. The
// com.example default is refused by Google Play, so a build with it cannot be
// published by mistake.
const appId = process.env.MOBILE_APP_ID || "com.example.totp";
const appName = process.env.MOBILE_APP_NAME || "LST Auth";

// Valid both as an Android application ID and an iOS bundle ID.
if (!/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)+$/.test(appId)) {
  throw new Error(`MOBILE_APP_ID is not a valid application ID: ${appId}`);
}
// Written as is into an Android string resource and an xcconfig: no character
// either format would interpret. 30 characters is the store title limit.
if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,29}$/u.test(appName)) {
  throw new Error(`MOBILE_APP_NAME must be 1 to 30 letters, digits, spaces, dots, dashes or underscores: ${appName}`);
}

const config: CapacitorConfig = {
  appId,
  appName,
  webDir: "dist",
  loggingBehavior: "none",
  server: {
    cleartext: Boolean(devServerUrl),
    ...(devServerUrl ? { url: devServerUrl } : {}),
  },
  android: {
    webContentsDebuggingEnabled: false,
    allowMixedContent: false,
  },
  ios: {
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    // The app makes no network request: keep the native HTTP and cookie
    // bridges off.
    CapacitorHttp: { enabled: false },
    CapacitorCookies: { enabled: false },
  },
};

export default config;
