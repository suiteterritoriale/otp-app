import { Button } from "@gouvfr-lasuite/ui-components";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { BACKUP_MAX_FILE_BYTES, BackupCodeError, isBackupFile, readBackup } from "../../core/backup";
import { parseImportText } from "../../core/import-text";
import { useI18n, type MessageKey } from "../../i18n";
import { ErrorText, Page } from "../components/layout";
import { SecretInput } from "../components/secret-input";
import { List, ListButton } from "../components/list";
import { Sheet } from "../components/sheet";
import { useImportDraft } from "../import-draft";
import { useVault } from "../vault-context";

export function ImportScreen() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { setEntries } = useImportDraft();
  const { expectSystemUi } = useVault();
  const fileInput = useRef<HTMLInputElement>(null);
  const [backup, setBackup] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [codeError, setCodeError] = useState<MessageKey | null>(null);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    setBackup(null);
    if (file.size > BACKUP_MAX_FILE_BYTES) {
      setError("import.tooLarge");
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      setError("import.unreadable");
      return;
    }
    if (isBackupFile(text)) {
      setBackup(text);
      return;
    }
    const { entries, invalid } = parseImportText(text);
    if (entries.length === 0) {
      setError("import.unknownFormat");
      return;
    }
    setEntries(entries, invalid);
    void navigate({ to: "/add/confirm" });
  }

  function closeBackup() {
    setBackup(null);
    setCode("");
    setCodeError(null);
  }

  async function decrypt() {
    if (!backup) return;
    setBusy(true);
    setCodeError(null);
    try {
      const entries = await readBackup(backup, code);
      setEntries(entries.map((e) => e.params));
      closeBackup();
      void navigate({ to: "/add/confirm" });
    } catch (caught) {
      setCodeError(caught instanceof BackupCodeError ? "import.wrongCode" : "import.corrupted");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title={t("import.title")} subtitle={t("import.intro")}>
      <List>
        <ListButton
          icon="upload_file"
          label={t("import.choose")}
          description={t("import.formats")}
          onClick={() => {
            expectSystemUi();
            fileInput.current?.click();
          }}
        />
      </List>
      <input
        ref={fileInput}
        type="file"
        accept=".json,.txt,application/json,text/plain"
        hidden
        onChange={(event) => {
          void onFile(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <ErrorText>{error && t(error)}</ErrorText>

      <Sheet open={backup !== null} onClose={closeBackup} title={t("import.backupTitle")}>
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void decrypt();
          }}
        >
          <p>{t("import.codePrompt")}</p>
          <SecretInput
            label={t("import.code")}
            variant="classic"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            autoCapitalize="characters"
            fullWidth
          />
          <ErrorText>{codeError && t(codeError)}</ErrorText>
          <Button type="submit" fullWidth disabled={busy || !code.trim()}>
            {t("import.decrypt")}
          </Button>
          <Button type="button" fullWidth variant="bordered" color="neutral" onClick={closeBackup}>
            {t("common.cancel")}
          </Button>
        </form>
      </Sheet>
    </Page>
  );
}
