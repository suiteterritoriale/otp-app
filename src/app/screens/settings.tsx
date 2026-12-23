import { Button, Input } from "@gouvfr-lasuite/ui-components";
import { useEffect, useState } from "react";
import { useI18n, type MessageKey, type Translate } from "../../i18n";
import { platform } from "../../platform";
import { Icon } from "../components/icon";
import { ErrorText, Page } from "../components/layout";
import { useToast } from "../components/toast";
import { keyStoreErrorMessage } from "./setup";
import { List, ListButton, ListExternalLink, ListLink } from "../components/list";
import { Sheet } from "../components/sheet";
import { LOCK_DELAYS } from "../settings";
import { useVault } from "../vault-context";

const SOURCE_URL = "https://github.com/suiteterritoriale/otp-app";

function lockDelayLabel(t: Translate, delay: number): string {
  if (delay === 0) return t("settings.lockImmediately");
  if (delay < 60) return t("settings.lockSeconds", { seconds: delay });
  return t(delay === 60 ? "settings.lockOneMinute" : "settings.lockMinutes", { minutes: delay / 60 });
}

/** Confirmation sheet that deletes the vault once the user typed a word. */
function ResetSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const { reset } = useVault();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const word = t("settings.reset.word");
  const close = () => {
    setTyped("");
    setFailed(false);
    onClose();
  };

  async function confirm() {
    setBusy(true);
    setFailed(false);
    try {
      await reset();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onClose={close} title={t("settings.reset.title")}>
      <p>{t("settings.reset.warning")}</p>
      <Input
        label={t("settings.reset.typeWord", { word })}
        variant="classic"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        autoComplete="off"
        fullWidth
      />
      <ErrorText>{failed && t("errors.generic")}</ErrorText>
      <Button
        fullWidth
        color="error"
        disabled={busy || typed.trim().toLocaleLowerCase() !== word.toLocaleLowerCase()}
        onClick={() => void confirm()}
      >
        {t("settings.reset.confirm")}
      </Button>
      <Button fullWidth variant="bordered" color="neutral" onClick={close}>
        {t("common.cancel")}
      </Button>
    </Sheet>
  );
}

/** Stand-alone trigger, used on the unlock screen when the key is lost. */
export function ResetVault() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button fullWidth color="error" variant="bordered" onClick={() => setOpen(true)}>
        {t("settings.reset.action")}
      </Button>
      <ResetSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** Offered while the accounts have no lock (web "no protection" mode). */
function ProtectSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const { changeProtection } = useVault();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  async function protect() {
    setBusy(true);
    setError(null);
    try {
      await changeProtection("passkey");
      toast(t("settings.protect.done"));
      onClose();
    } catch (caught) {
      setError(keyStoreErrorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={t("settings.protect.title")}>
      <p>{t("settings.protect.description")}</p>
      <ErrorText>{error && t(error)}</ErrorText>
      <Button fullWidth disabled={busy} data-testid="protect-confirm" onClick={() => void protect()}>
        {t("settings.protect.action")}
      </Button>
      <Button fullWidth variant="bordered" color="neutral" onClick={onClose}>
        {t("common.cancel")}
      </Button>
    </Sheet>
  );
}

export function SettingsScreen() {
  const { t } = useI18n();
  const { settings, updateSettings, protection } = useVault();
  const [lockOpen, setLockOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [protectOpen, setProtectOpen] = useState(false);
  const [canUsePasskey, setCanUsePasskey] = useState(false);

  useEffect(() => {
    if (protection !== "browser") return;
    void platform.availableProtections().then((kinds) => setCanUsePasskey(kinds.includes("passkey")));
  }, [protection]);

  return (
    <Page title={t("settings.title")}>
      <h2 className="section-title">{t("settings.data")}</h2>
      <List>
        <ListLink icon="save" to="/export" label={t("settings.export")} description={t("settings.exportHint")} />
        <ListLink icon="restore" to="/import" label={t("settings.import")} description={t("settings.importHint")} />
      </List>

      <h2 className="section-title">{t("settings.security")}</h2>
      <List>
        {protection === "browser" && canUsePasskey && (
          <ListButton
            icon="lock"
            label={t("settings.protect.title")}
            description={t("settings.protect.hint")}
            trailing={<Icon name="chevron_right" />}
            testId="protect-open"
            onClick={() => setProtectOpen(true)}
          />
        )}
        <ListButton
          icon="timer"
          label={t("settings.lockAfter")}
          description={lockDelayLabel(t, settings.lockAfterSeconds)}
          trailing={<Icon name="chevron_right" />}
          onClick={() => setLockOpen(true)}
        />
        <ListButton icon="delete" danger label={t("settings.reset.action")} onClick={() => setResetOpen(true)} />
      </List>
      {protection === "passkey" && <p className="muted">{t("settings.passkeyWarning")}</p>}

      <h2 className="section-title">{t("settings.about")}</h2>
      <List>
        <ListExternalLink
          icon="info"
          href={SOURCE_URL}
          label={`${t("app.name")} ${__APP_VERSION__}`}
          description={t("settings.license")}
        />
        {__PRIVACY_POLICY_URL__ && (
          <ListExternalLink icon="policy" href={__PRIVACY_POLICY_URL__} label={t("settings.privacyPolicy")} />
        )}
        {__LEGAL_NOTICE_URL__ && (
          <ListExternalLink icon="gavel" href={__LEGAL_NOTICE_URL__} label={t("settings.legalNotice")} />
        )}
      </List>

      <Sheet open={lockOpen} onClose={() => setLockOpen(false)} title={t("settings.lockAfter")}>
        <List>
          {LOCK_DELAYS.map((delay) => (
            <ListButton
              key={delay}
              icon={settings.lockAfterSeconds === delay ? "radio_button_checked" : "radio_button_unchecked"}
              selected={settings.lockAfterSeconds === delay}
              label={lockDelayLabel(t, delay)}
              onClick={() => {
                updateSettings({ lockAfterSeconds: delay });
                setLockOpen(false);
              }}
            />
          ))}
        </List>
      </Sheet>
      <ResetSheet open={resetOpen} onClose={() => setResetOpen(false)} />
      <ProtectSheet open={protectOpen} onClose={() => setProtectOpen(false)} />
    </Page>
  );
}
