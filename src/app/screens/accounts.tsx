import { Alert, Button, Input, VariantType } from "@gouvfr-lasuite/ui-components";
import { useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useI18n } from "../../i18n";
import { AccountRow } from "../components/account-row";
import { Icon } from "../components/icon";
import { BigActionButton, LabeledButton, Page } from "../components/layout";
import { useNow, useScreenCaptured } from "../hooks";
import { useVault } from "../vault-context";
import { AddSheet } from "./add";

/** Shown until the accounts are covered by an encrypted backup. */
function BackupReminder() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { accounts, settings } = useVault();
  const [later, setLater] = useState(false);

  const backedUp = settings.backedUpIds;
  const covered = backedUp !== null && accounts.every((account) => backedUp.includes(account.id));
  if (later || covered || accounts.length === 0) return null;
  return (
    <Alert type={VariantType.WARNING}>
      <div className="stack">
        <p>{t(backedUp === null ? "backupReminder.none" : "backupReminder.outdated")}</p>
        <div className="row">
          <Button size="small" onClick={() => void navigate({ to: "/export" })}>
            {t("backupReminder.action")}
          </Button>
          <Button
            size="small"
            variant="tertiary"
            color="neutral"
            data-testid="backup-later"
            onClick={() => setLater(true)}
          >
            {t("backupReminder.later")}
          </Button>
        </div>
      </div>
    </Alert>
  );
}

/** First run: explains in a few steps how an account gets added. */
function EmptyState({ onScan, onOther }: { onScan: () => void; onOther: () => void }) {
  const { t } = useI18n();
  return (
    <div className="stack">
      <p>{t("empty.intro")}</p>
      <ol className="steps">
        <li>{t("empty.step1")}</li>
        <li>{t("empty.step2")}</li>
        <li>{t("empty.step3")}</li>
      </ol>
      <BigActionButton icon="qr_code_scanner" label={t("add.scan")} description={t("add.scanHint")} onClick={onScan} />
      <Button fullWidth variant="bordered" color="neutral" onClick={onOther}>
        {t("empty.other")}
      </Button>
    </div>
  );
}

/**
 * True when the page needs scrolling. The search field's own height is left
 * out of the measure so showing it cannot make it disappear again.
 */
function usePageOverflows(searchField: RefObject<HTMLDivElement | null>, deps: unknown[]): boolean {
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    // On wide screens the app card scrolls by itself, not the document.
    const scroller = (): HTMLElement => {
      const card = document.querySelector<HTMLElement>(".app");
      return card && getComputedStyle(card).overflowY === "auto" ? card : document.documentElement;
    };
    const measure = () => {
      const element = scroller();
      const searchHeight = searchField.current?.offsetHeight ?? 0;
      setOverflows(element.scrollHeight - searchHeight > element.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    const main = document.getElementById("main");
    if (main) observer.observe(main);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return overflows;
}

export function AccountsScreen() {
  const { t } = useI18n();
  const { accounts } = useVault();
  const navigate = useNavigate();
  const now = useNow();
  const captured = useScreenCaptured();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const searchField = useRef<HTMLDivElement>(null);
  const overflows = usePageOverflows(searchField, [accounts.length]);
  // Keep the field while a search is typed, even if the results fit.
  const showSearch = overflows || query !== "";

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const sorted = [...accounts].sort((a, b) =>
      (a.issuer || a.account).localeCompare(b.issuer || b.account, undefined, { sensitivity: "base" }),
    );
    if (!needle) return sorted;
    return sorted.filter(
      (a) => a.issuer.toLocaleLowerCase().includes(needle) || a.account.toLocaleLowerCase().includes(needle),
    );
  }, [accounts, query]);

  return (
    <Page
      title={t("accounts.title")}
      back={false}
      bottom={
        <>
          <LabeledButton icon="settings" label={t("settings.title")} onClick={() => void navigate({ to: "/settings" })} />
          <LabeledButton icon="add" label={t("accounts.add")} primary testId="add-account" onClick={() => setAdding(true)} />
        </>
      }
    >
      {captured ? (
        <p className="capture-shield" role="alert">
          {t("accounts.captured")}
        </p>
      ) : accounts.length === 0 ? (
        <EmptyState onScan={() => void navigate({ to: "/add/scan" })} onOther={() => setAdding(true)} />
      ) : (
        <>
          <BackupReminder />
          {showSearch && (
            <div ref={searchField}>
              <Input
                label={t("accounts.search")}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                icon={<Icon name="search" />}
                fullWidth
              />
            </div>
          )}
          <p className="muted">{t("accounts.tapToCopy")}</p>
          <ul className="list" aria-label={t("accounts.title")}>
            {visible.map((account) => (
              <AccountRow key={account.id} account={account} now={now} />
            ))}
          </ul>
          {visible.length === 0 && <p className="muted">{t("accounts.noMatch")}</p>}
        </>
      )}

      <AddSheet open={adding} onClose={() => setAdding(false)} />
    </Page>
  );
}
