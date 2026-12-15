import { Button, TextArea } from "@gouvfr-lasuite/ui-components";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { parseImportText } from "../../core/import-text";
import { useI18n, type MessageKey } from "../../i18n";
import { BigActionButton, ErrorText, Page } from "../components/layout";
import { List, ListButton } from "../components/list";
import { Sheet } from "../components/sheet";
import { useImportDraft } from "../import-draft";
import { readQrCodes } from "../qr";
import { useVault } from "../vault-context";

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/**
 * Sends parsed accounts to the confirmation screen. Returns null on success,
 * otherwise the message explaining why nothing could be added.
 */
function useReview() {
  const navigate = useNavigate();
  const { setEntries } = useImportDraft();
  return (source: string): MessageKey | null => {
    const { entries, invalid } = parseImportText(source);
    if (entries.length === 0) return invalid > 0 ? "add.invalidLink" : "add.nothingFound";
    setEntries(entries, invalid);
    void navigate({ to: "/add/confirm" });
    return null;
  };
}

/** The ways to add an account, offered from the account list. */
export function AddSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const review = useReview();
  const { expectSystemUi } = useVault();
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<MessageKey | null>(null);

  function go(to: "/add/scan" | "/add/manual" | "/add/link" | "/import") {
    onClose();
    void navigate({ to });
  }

  async function onImage(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (file.size > MAX_IMAGE_BYTES) {
      setError("add.imageTooLarge");
      return;
    }
    try {
      const codes = await readQrCodes(file);
      const failure = codes.length === 0 ? "add.noQrCode" : review(codes.join("\n"));
      if (failure) setError(failure);
      else onClose();
    } catch {
      setError("add.imageUnreadable");
    }
  }

  return (
    <Sheet
      open={open}
      onClose={() => {
        setError(null);
        onClose();
      }}
      title={t("add.title")}
    >
      <BigActionButton
        icon="qr_code_scanner"
        label={t("add.scan")}
        description={t("add.scanHint")}
        onClick={() => go("/add/scan")}
      />
      <h3 className="section-title">{t("add.otherWays")}</h3>
      <List>
        <ListButton
          icon="image"
          label={t("add.image")}
          description={t("add.imageHint")}
          onClick={() => {
            expectSystemUi();
            fileInput.current?.click();
          }}
        />
        <ListButton
          icon="keyboard"
          label={t("add.manual")}
          description={t("add.manualHint")}
          onClick={() => go("/add/manual")}
        />
        <ListButton icon="link" label={t("add.link")} description={t("add.linkShortHint")} onClick={() => go("/add/link")} />
        <ListButton
          icon="upload_file"
          label={t("add.importFile")}
          description={t("add.importHint")}
          onClick={() => go("/import")}
        />
      </List>
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          void onImage(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <ErrorText>{error && t(error)}</ErrorText>
    </Sheet>
  );
}

export function LinkScreen() {
  const { t } = useI18n();
  const review = useReview();
  const [text, setText] = useState("");
  const [error, setError] = useState<MessageKey | null>(null);

  return (
    <Page title={t("add.link")} subtitle={t("add.linkHint")}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          setError(review(text));
        }}
      >
        <TextArea
          label={t("add.linkLabel")}
          variant="classic"
          value={text}
          onChange={(event) => setText(event.target.value)}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          rows={5}
          fullWidth
          data-testid="link-input"
        />
        <ErrorText>{error && t(error)}</ErrorText>
        <Button type="submit" fullWidth disabled={!text.trim()} data-testid="link-submit">
          {t("common.continue")}
        </Button>
      </form>
    </Page>
  );
}
