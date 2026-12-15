import type { CapacitorConfig } from "@capacitor/cli";

// Dev-only hot reload: the WebView loads the Vite dev server instead of the
// bundled dist/. Must never be set for a release build, the
// check-release-config script and a gradle guard refuse it.
const devServerUrl = process.env.MOBILE_DEV_SERVER_URL;

const config: CapacitorConfig = {
  appId: process.env.MOBILE_APP_ID || "fr.gouv.anct.suite.totp",
  appName: process.env.MOBILE_APP_NAME || "LST Auth",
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
