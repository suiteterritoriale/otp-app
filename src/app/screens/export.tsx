import { Alert, Button, Checkbox, VariantType } from "@gouvfr-lasuite/ui-components";
import { useState } from "react";
import {
  BACKUP_FILE_EXTENSION,
  createBackup,
  formatBackupCode,
  generateBackupCode,
  readBackup,
} from "../../core/backup";
import type { Entry } from "../../core/entries";
import { buildMigrationUris, isMigrationCompatible } from "../../core/google-migration";
import { serializeOtpAuthUri } from "../../core/otpauth";
import { useI18n, type MessageKey } from "../../i18n";
import { platform } from "../../platform";
import { ErrorText, Page } from "../components/layout";
import { List, ListButton } from "../components/list";
import { Sheet } from "../components/sheet";
import { useToast } from "../components/toast";
import { useScreenCaptured } from "../hooks";
import { useVault } from "../vault-context";
import { QrImage } from "./account";
import { keyStoreErrorMessage } from "./setup";

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

type Mode = "backup" | "qr" | "plain" | null;

export function ExportScreen() {
  const { t } = useI18n();
  const toast = useToast();
  const captured = useScreenCaptured();
  const { accounts, confirmPresence, readEntries, updateSettings, expectSystemUi } = useVault();
  const [mode, setMode] = useState<Mode>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState<MessageKey | null>(null);

  // Backup
  const [code, setCode] = useState<string | null>(null);
  const [written, setWritten] = useState(false);
  // Transfer QR codes
  const [uris, setUris] = useState<string[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [index, setIndex] = useState(0);
  // Plain export
  const [accepted, setAccepted] = useState(false);

  function close() {
    setError(null);
    setMode(null);
    setEntries([]);
    setCode(null);
    setWritten(false);
    setUris([]);
    setAccepted(false);
  }

  // Every way of getting secrets out of the app asks for the device lock or
  // passkey again, even though the vault is already unlocked.
  async function open(next: Exclude<Mode, null>) {
    setError(null);
    let read: Entry[];
    try {
      await confirmPresence();
      read = await readEntries();
    } catch (caught) {
      setError(keyStoreErrorMessage(caught));
      return;
    }
    setEntries(read);
    if (next === "backup") {
      setCode(await generateBackupCode());
    } else if (next === "qr") {
      const compatible = read.filter((e) => isMigrationCompatible(e.params));
      setSkipped(read.length - compatible.length);
      const batchId = crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff;
      setUris(buildMigrationUris(compatible.map((e) => e.params), batchId));
      setIndex(0);
    }
    setMode(next);
  }

  async function saveBackup() {
    if (!code) return;
    setError(null);
    try {
      const file = await createBackup(entries, code);
      // Never hand over a backup that cannot be restored.
      if ((await readBackup(file, code)).length !== entries.length) throw new Error("Backup check failed");
      expectSystemUi();
      // Cancelled save dialog: stay on the sheet, the user can try again.
      if (!(await platform.saveFile(`lst-auth-${today()}${BACKUP_FILE_EXTENSION}`, file, "application/json"))) return;
      updateSettings({ backedUpIds: entries.map((e) => e.id) });
      toast(t("export.backup.saved"));
      close();
    } catch {
      setError("errors.generic");
    }
  }

  async function savePlain() {
    setError(null);
    try {
      const text = `${entries.map((e) => serializeOtpAuthUri(e.params)).join("\n")}\n`;
      expectSystemUi();
      if (!(await platform.saveFile(`lst-auth-${today()}.txt`, text, "text/plain"))) return;
      toast(t("export.plain.saved"));
      close();
    } catch {
      setError("errors.generic");
    }
  }

  return (
    <Page title={t("export.title")} subtitle={t("export.intro")}>
      {accounts.length === 0 ? (
        <p className="muted">{t("export.empty")}</p>
      ) : (
        <List>
          <ListButton
            icon="enhanced_encryption"
            label={t("export.backup.title")}
            description={t("export.backup.description")}
            onClick={() => void open("backup")}
          />
          <ListButton
            icon="qr_code_2"
            label={t("export.qr.title")}
            description={t("export.qr.description")}
            onClick={() => void open("qr")}
          />
          <ListButton
            icon="description"
            label={t("export.plain.title")}
            description={t("export.plain.description")}
            onClick={() => void open("plain")}
          />
        </List>
      )}
      <ErrorText>{error && mode === null && t(error)}</ErrorText>

      <Sheet open={mode === "backup"} onClose={close} title={t("export.backup.title")}>
        <p>{t("export.backup.codeIntro")}</p>
        {code && (
          <p className="backup-code">
            {/* aria-label is ignored on a paragraph: spell the code out instead. */}
            <span className="visually-hidden">{code.split("").join(" ")}</span>
            {formatBackupCode(code)
              .split("-")
              .map((group, i) => (
                <span key={i} className="backup-code-group" aria-hidden="true">
                  {group}
                </span>
              ))}
          </p>
        )}
        <Alert type={VariantType.WARNING}>{t("export.backup.codeWarning")}</Alert>
        <Checkbox
          label={t("export.backup.written")}
          checked={written}
          onChange={(event) => setWritten(event.target.checked)}
        />
        <ErrorText>{error && t(error)}</ErrorText>
        <Button fullWidth disabled={!written} onClick={() => void saveBackup()}>
          {t("export.backup.save")}
        </Button>
        <Button fullWidth variant="bordered" color="neutral" onClick={close}>
          {t("common.cancel")}
        </Button>
      </Sheet>

      <Sheet open={mode === "qr" && !captured} onClose={close} title={t("export.qr.title")}>
        <Alert type={VariantType.WARNING}>{t("account.qrWarning")}</Alert>
        {skipped > 0 && <p className="muted">{t("export.qr.skipped", { count: skipped })}</p>}
        {uris.length > 0 && (
          <>
            <QrImage text={uris[index]} label={t("export.qr.label", { index: index + 1, total: uris.length })} />
            <p className="muted" aria-live="polite">
              {t("export.qr.label", { index: index + 1, total: uris.length })}
            </p>
            {uris.length > 1 && (
              <div className="row">
                <Button variant="bordered" color="neutral" disabled={index === 0} onClick={() => setIndex(index - 1)}>
                  {t("common.previous")}
                </Button>
                <div className="spacer" />
                <Button disabled={index === uris.length - 1} onClick={() => setIndex(index + 1)}>
                  {t("common.next")}
                </Button>
              </div>
            )}
          </>
        )}
        <Button fullWidth variant="bordered" color="neutral" onClick={close}>
          {t("common.close")}
        </Button>
      </Sheet>

      <Sheet open={mode === "plain"} onClose={close} title={t("export.plain.title")}>
        <Alert type={VariantType.ERROR}>{t("export.plain.warning")}</Alert>
        <Checkbox
          label={t("export.plain.accept")}
          checked={accepted}
          onChange={(event) => setAccepted(event.target.checked)}
        />
        <ErrorText>{error && t(error)}</ErrorText>
        <Button fullWidth color="error" disabled={!accepted} onClick={() => void savePlain()}>
          {t("export.plain.save")}
        </Button>
        <Button fullWidth variant="bordered" color="neutral" onClick={close}>
          {t("common.cancel")}
        </Button>
      </Sheet>
    </Page>
  );
}
