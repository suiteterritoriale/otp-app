import { Alert, Button, Input, VariantType } from "@gouvfr-lasuite/ui-components";
import { Navigate, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { totpRemaining } from "../../core/otp";
import { serializeOtpAuthUri } from "../../core/otpauth";
import type { UnlockedAccount } from "../../core/vault";
import { useI18n, type MessageKey } from "../../i18n";
import {
  accountLabel,
  CodeProgress,
  codeClass,
  displayCode,
  EXPIRING_SECONDS,
  groupCode,
  totpCodeLabel,
  useCopyCode,
  useTotpCode,
} from "../components/account-row";
import { ErrorText, Page } from "../components/layout";
import { List, ListButton } from "../components/list";
import { Sheet } from "../components/sheet";
import { useToast } from "../components/toast";
import { useNow, useScreenCaptured } from "../hooks";
import { qrCodeSvg } from "../qr";
import { useVault } from "../vault-context";
import { keyStoreErrorMessage } from "./setup";

/** Shows an SVG QR code for `text`, revoking the object URL when gone. */
export function QrImage({ text, label }: { text: string; label: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let current: string | null = null;
    let cancelled = false;
    void qrCodeSvg(text).then((created) => {
      if (cancelled) URL.revokeObjectURL(created);
      else setUrl((current = created));
    });
    return () => {
      cancelled = true;
      if (current) URL.revokeObjectURL(current);
    };
  }, [text]);
  return url ? <img className="qr-image" src={url} alt={label} /> : null;
}

function LiveCode({ account }: { account: UnlockedAccount }) {
  const { t } = useI18n();
  const now = useNow();
  const code = useTotpCode(account, now);
  const { copy, copyNextHotp } = useCopyCode(account);
  const [hotpCode, setHotpCode] = useState<string | null>(null);

  if (account.type === "hotp") {
    return (
      <>
        <span className={codeClass(account.digits, false)}>{hotpCode ? groupCode(hotpCode) : "••• •••"}</span>
        <Button
          variant="bordered"
          color="neutral"
          onClick={async () => {
            const value = await copyNextHotp();
            if (value) setHotpCode(value);
          }}
        >
          {t("account.generate")}
        </Button>
      </>
    );
  }

  const remaining = totpRemaining(now, account.period);
  const expiring = remaining <= EXPIRING_SECONDS;
  return (
    <button
      type="button"
      className="account-code-button"
      disabled={!code}
      onClick={() => code && void copy(code)}
      aria-label={code ? totpCodeLabel(t, code, remaining) : ""}
    >
      <span className={codeClass(account.digits, expiring)} aria-hidden="true">
        {displayCode(account, code)}
      </span>
      <CodeProgress remaining={remaining} period={account.period} />
    </button>
  );
}

export function AccountScreen() {
  const { t } = useI18n();
  const { id } = useParams({ from: "/accounts/$id" });
  const navigate = useNavigate();
  const toast = useToast();
  const captured = useScreenCaptured();
  const { accounts, renameEntry, deleteEntry, readEntries, confirmPresence } = useVault();
  const account = accounts.find((a) => a.id === id);
  const [renaming, setRenaming] = useState(false);
  const [issuer, setIssuer] = useState(account?.issuer ?? "");
  const [name, setName] = useState(account?.account ?? "");
  const [error, setError] = useState<MessageKey | null>(null);
  const [qrUri, setQrUri] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  if (!account) return <Navigate to="/" replace />;
  const { title, subtitle } = accountLabel(account);

  async function save() {
    setError(null);
    if (issuer.includes(":") || name.includes(":")) {
      setError("manual.colon");
      return;
    }
    try {
      await renameEntry(id, issuer.trim(), name.trim());
      setRenaming(false);
      toast(t("account.saved"));
    } catch {
      setError("errors.generic");
    }
  }

  async function showQr() {
    setError(null);
    try {
      await confirmPresence();
      const entry = (await readEntries()).find((e) => e.id === id);
      if (entry) setQrUri(serializeOtpAuthUri(entry.params));
    } catch (caught) {
      setError(keyStoreErrorMessage(caught));
    }
  }

  async function remove() {
    try {
      await deleteEntry(id);
    } catch {
      setDeleting(false);
      setError("errors.generic");
      return;
    }
    toast(t("account.deleted"));
    void navigate({ to: "/", replace: true });
  }

  return (
    <Page title={title} hideTitle>
      <div className="account-hero">
        <div>
          <h2 className="page-title">{title}</h2>
          {subtitle && <p className="muted">{subtitle}</p>}
        </div>
        {captured ? <p className="capture-shield">{t("accounts.captured")}</p> : <LiveCode account={account} />}
      </div>

      <List>
        <ListButton icon="edit" label={t("account.rename")} onClick={() => setRenaming(true)} />
        <ListButton
          icon="qr_code_2"
          label={t("account.showQr")}
          description={t("account.transferHint")}
          onClick={() => void showQr()}
        />
        <ListButton icon="delete" danger label={t("account.delete")} onClick={() => setDeleting(true)} />
      </List>
      <ErrorText>{error && !renaming && t(error)}</ErrorText>

      <h2 className="section-title">{t("account.settings")}</h2>
      <dl className="details">
        <dt>{t("fields.type")}</dt>
        <dd>{account.steam ? t("fields.steam") : account.type.toUpperCase()}</dd>
        <dt>{t("fields.algorithm")}</dt>
        <dd>{account.algorithm}</dd>
        <dt>{t("fields.digits")}</dt>
        <dd>{account.digits}</dd>
        {account.type === "totp" ? (
          <>
            <dt>{t("fields.period")}</dt>
            <dd>{account.period}</dd>
          </>
        ) : (
          <>
            <dt>{t("fields.counter")}</dt>
            <dd>{account.counter}</dd>
          </>
        )}
      </dl>

      <Sheet open={renaming} onClose={() => setRenaming(false)} title={t("account.rename")}>
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Input label={t("fields.issuer")} variant="classic" value={issuer} onChange={(e) => setIssuer(e.target.value)} fullWidth />
          <Input label={t("fields.account")} variant="classic" value={name} onChange={(e) => setName(e.target.value)} fullWidth />
          <ErrorText>{error && t(error)}</ErrorText>
          <Button type="submit" fullWidth>
            {t("common.save")}
          </Button>
          <Button type="button" fullWidth variant="bordered" color="neutral" onClick={() => setRenaming(false)}>
            {t("common.cancel")}
          </Button>
        </form>
      </Sheet>

      <Sheet open={qrUri !== null && !captured} onClose={() => setQrUri(null)} title={t("account.showQr")}>
        <Alert type={VariantType.WARNING}>{t("account.qrWarning")}</Alert>
        {qrUri && <QrImage text={qrUri} label={t("account.qrLabel", { name: title })} />}
        <Button fullWidth variant="bordered" color="neutral" onClick={() => setQrUri(null)}>
          {t("account.hideQr")}
        </Button>
      </Sheet>

      <Sheet open={deleting} onClose={() => setDeleting(false)} title={t("account.deleteTitle")}>
        <p>{t("account.deleteWarning")}</p>
        <Button fullWidth color="error" onClick={() => void remove()}>
          {t("account.deleteAction")}
        </Button>
        <Button fullWidth variant="bordered" color="neutral" onClick={() => setDeleting(false)}>
          {t("common.cancel")}
        </Button>
      </Sheet>
    </Page>
  );
}
