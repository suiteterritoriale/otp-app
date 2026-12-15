import { Alert, Button, VariantType } from "@gouvfr-lasuite/ui-components";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { MAX_ENTRIES } from "../../core/entries";
import { useI18n, type MessageKey } from "../../i18n";
import { ErrorText, Page } from "../components/layout";
import { useToast } from "../components/toast";
import { useImportDraft } from "../import-draft";
import { useVault } from "../vault-context";

/** Every account is shown to the user before it is saved. */
export function ConfirmScreen() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const toast = useToast();
  const { entries, skipped, setEntries } = useImportDraft();
  const { accounts, addEntries } = useVault();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  if (entries.length === 0) return <Navigate to="/" replace />;

  async function confirm() {
    setError(null);
    if (accounts.length + entries.length > MAX_ENTRIES) {
      setError("confirm.tooMany");
      return;
    }
    setBusy(true);
    try {
      const { added, updated, unchanged } = await addEntries(entries);
      setEntries([]);
      toast(
        added === entries.length
          ? t("confirm.added", { count: added })
          : t("confirm.addedSummary", { added, updated, unchanged }),
      );
      void navigate({ to: "/", replace: true });
    } catch {
      setError("errors.generic");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title={t("confirm.title")} subtitle={t("confirm.intro", { count: entries.length })}>
      {skipped > 0 && (
        <Alert type={VariantType.WARNING}>{t("confirm.skipped", { count: skipped })}</Alert>
      )}
      <ul className="list">
        {entries.map((entry, index) => {
          const title = entry.issuer || entry.account || t("confirm.noIssuer");
          return (
            <li key={index} className="account">
              <div className="account-row account-row--static">
                <span className="account-labels">
                  <div className="account-issuer">{title}</div>
                  {entry.issuer && <div className="account-name">{entry.account}</div>}
                  <div className="account-name">
                    {entry.steam
                      ? t("fields.steam")
                      : `${entry.type.toUpperCase()} · ${entry.algorithm} · ${entry.digits}${entry.type === "totp" ? ` · ${entry.period} s` : ""}`}
                  </div>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      <ErrorText>{error && t(error)}</ErrorText>
      <Button fullWidth disabled={busy} data-testid="confirm-add" onClick={() => void confirm()}>
        {t("confirm.action", { count: entries.length })}
      </Button>
      <Button
        fullWidth
        variant="bordered"
        color="neutral"
        onClick={() => {
          setEntries([]);
          void navigate({ to: "/", replace: true });
        }}
      >
        {t("common.cancel")}
      </Button>
    </Page>
  );
}
