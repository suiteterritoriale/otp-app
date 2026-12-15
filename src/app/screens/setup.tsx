import { Alert, Button, Checkbox, VariantType } from "@gouvfr-lasuite/ui-components";
import { useEffect, useState } from "react";
import { useI18n, type MessageKey } from "../../i18n";
import { KeyStoreError, platform, type ProtectionKind } from "../../platform";
import { ErrorText, Logo } from "../components/layout";
import { Sheet } from "../components/sheet";
import { useVault } from "../vault-context";

export function keyStoreErrorMessage(error: unknown): MessageKey {
  if (error instanceof KeyStoreError) {
    switch (error.reason) {
      case "cancelled":
        return "errors.cancelled";
      case "unavailable":
        return "errors.unavailable";
      case "invalidated":
        return "errors.invalidated";
    }
  }
  return "errors.generic";
}

/** Full-screen layout without top bar, for setup and unlock. */
export function HeroScreen({ title, children }: { title: string; children: React.ReactNode }) {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <main className="page page--no-actions" id="main">
      <div className="hero">
        <Logo className="hero-logo" />
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

export function SetupScreen() {
  const { t } = useI18n();
  const { create } = useVault();
  const [kinds, setKinds] = useState<ProtectionKind[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [unprotectedOpen, setUnprotectedOpen] = useState(false);
  const [acceptUnprotected, setAcceptUnprotected] = useState(false);

  useEffect(() => {
    void platform.availableProtections().then(setKinds);
  }, []);

  async function choose(kind: ProtectionKind) {
    setBusy(true);
    setError(null);
    try {
      await create(kind);
    } catch (caught) {
      setError(keyStoreErrorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  const primary = kinds?.find((kind) => kind === "device" || kind === "passkey");

  return (
    <HeroScreen title={t("setup.title")}>
      <p className="hero-lead">{t("setup.intro")}</p>

      {kinds?.length === 0 && (
        <Alert type={VariantType.WARNING}>
          <div className="stack">
            <p>{t("setup.noDeviceLock")}</p>
            <Button variant="secondary" onClick={() => void platform.availableProtections().then(setKinds)}>
              {t("setup.retry")}
            </Button>
          </div>
        </Alert>
      )}

      {primary && (
        <div className="stack">
          <Button fullWidth size="medium" disabled={busy} data-testid="setup-start" onClick={() => void choose(primary)}>
            {t("setup.start")}
          </Button>
          <p className="muted">{t(primary === "device" ? "setup.device.hint" : "setup.passkey.hint")}</p>
        </div>
      )}
      <ErrorText>{error && t(error)}</ErrorText>

      {kinds?.includes("browser") && (
        <button
          type="button"
          className="text-link"
          disabled={busy}
          data-testid="setup-unprotected"
          onClick={() => setUnprotectedOpen(true)}
        >
          {t("setup.browser.action")}
        </button>
      )}

      <Sheet open={unprotectedOpen} onClose={() => setUnprotectedOpen(false)} title={t("setup.browser.title")}>
        <p>{t("setup.browser.description")}</p>
        <Checkbox
          label={t("setup.browser.accept")}
          checked={acceptUnprotected}
          data-testid="setup-unprotected-accept"
          onChange={(event) => setAcceptUnprotected(event.target.checked)}
        />
        <Button
          fullWidth
          disabled={busy || !acceptUnprotected}
          data-testid="setup-unprotected-confirm"
          onClick={() => {
            setUnprotectedOpen(false);
            void choose("browser");
          }}
        >
          {t("setup.browser.action")}
        </Button>
        <Button fullWidth variant="bordered" color="neutral" onClick={() => setUnprotectedOpen(false)}>
          {t("common.cancel")}
        </Button>
      </Sheet>
    </HeroScreen>
  );
}
