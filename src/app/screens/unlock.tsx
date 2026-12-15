import { Button } from "@gouvfr-lasuite/ui-components";
import { Icon } from "../components/icon";
import { useEffect, useRef, useState } from "react";
import { useI18n, type MessageKey } from "../../i18n";
import { KeyStoreError } from "../../platform";
import { ErrorText } from "../components/layout";
import { useVault } from "../vault-context";
import { ResetVault } from "./settings";
import { HeroScreen, keyStoreErrorMessage } from "./setup";

/** Failed attempts after which the way out (delete and restore) is offered. */
const ATTEMPTS_BEFORE_HELP = 2;

export function UnlockScreen() {
  const { t } = useI18n();
  const { unlock, protection } = useVault();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [lost, setLost] = useState(false);
  const [failures, setFailures] = useState(0);
  const attempted = useRef(false);

  async function attempt() {
    setBusy(true);
    setError(null);
    try {
      await unlock();
    } catch (caught) {
      setError(keyStoreErrorMessage(caught));
      setFailures((count) => count + 1);
      if (caught instanceof KeyStoreError && caught.reason === "invalidated") setLost(true);
    } finally {
      setBusy(false);
    }
  }

  // The native prompt and the browser key need no user gesture; WebAuthn
  // does in some browsers, so passkeys wait for the button. Never prompt while
  // the app is in the background (it may have just locked there).
  useEffect(() => {
    if (protection === "passkey") return;
    const tryOnce = () => {
      if (attempted.current || document.hidden) return;
      attempted.current = true;
      void attempt();
    };
    tryOnce();
    document.addEventListener("visibilitychange", tryOnce);
    return () => document.removeEventListener("visibilitychange", tryOnce);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [protection]);

  return (
    <HeroScreen title={t("app.name")}>
      <p className="muted">{t(protection === "passkey" ? "unlock.passkey" : "unlock.device")}</p>
      <Button fullWidth disabled={busy} icon={<Icon name="lock_open" />} data-testid="unlock" onClick={() => void attempt()}>
        {t("unlock.action")}
      </Button>
      <ErrorText>{error && t(error)}</ErrorText>
      {(lost || failures >= ATTEMPTS_BEFORE_HELP) && (
        <div className="stack">
          <p>{t(lost ? "unlock.lost" : "unlock.trouble")}</p>
          <ResetVault />
        </div>
      )}
    </HeroScreen>
  );
}

/** The stored vault could not be read: retry, or start over. */
export function LoadErrorScreen() {
  const { t } = useI18n();
  const { reload } = useVault();
  return (
    <HeroScreen title={t("app.name")}>
      <p role="alert">{t("unlock.loadError")}</p>
      <Button fullWidth onClick={() => void reload()}>
        {t("setup.retry")}
      </Button>
      <ResetVault />
    </HeroScreen>
  );
}
