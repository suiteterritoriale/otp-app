import "@gouvfr-lasuite/ui-components/style";
import "@gouvfr-lasuite/ui-components/fonts/marianne";
// The same icon fonts as "@gouvfr-lasuite/ui-components/fonts/material-icons",
// shipped as files instead of data: URIs, which the CSP does not allow.
import "@fontsource/material-icons/400.css";
import "@fontsource/material-icons-outlined/400.css";
import "./app/styles.css";

import { Capacitor } from "@capacitor/core";
import { CunninghamProvider } from "@gouvfr-lasuite/ui-components";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "./app/components/toast";
import { ImportDraftProvider } from "./app/import-draft";
import { router } from "./app/router";
import { VaultProvider } from "./app/vault-context";
import { detectLanguage, I18nProvider, makeTranslate } from "./i18n";
import { setDesktopUnlockReason } from "./platform/desktop";
import { setNativeUnlockReason } from "./platform/native";

const language = detectLanguage();
document.documentElement.lang = language;
// Lets the stylesheet keep the framed wide-screen layout for browsers and
// desktop, not for the native mobile apps.
if (Capacitor.isNativePlatform()) document.documentElement.classList.add("native");
setNativeUnlockReason(makeTranslate(language)("unlock.reason"));
setDesktopUnlockReason(makeTranslate(language)("unlock.reasonDesktop"));

// Dark mode is disabled for now. Setting this to true makes the app follow the
// system light/dark setting again (ui-kit themes anct-light / anct-dark); also
// change <meta name="color-scheme"> in index.html to "light dark".
const DARK_MODE = false;

function useDarkMode(): boolean {
  const query = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => DARK_MODE && window.matchMedia(query).matches);
  useEffect(() => {
    if (!DARK_MODE) return;
    const media = window.matchMedia(query);
    const onChange = () => setDark(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return dark;
}

function App() {
  const dark = useDarkMode();
  return (
    <CunninghamProvider theme={dark ? "anct-dark" : "anct-light"} currentLocale={language === "fr" ? "fr-FR" : "en-US"}>
      <I18nProvider language={language}>
        <ToastProvider>
          <VaultProvider>
            <ImportDraftProvider>
              <RouterProvider router={router} />
            </ImportDraftProvider>
          </VaultProvider>
        </ToastProvider>
      </I18nProvider>
    </CunninghamProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
