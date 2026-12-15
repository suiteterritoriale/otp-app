import { Button } from "@gouvfr-lasuite/ui-components";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { parseImportText } from "../../core/import-text";
import type { OtpParams } from "../../core/otp";
import { useI18n, type MessageKey } from "../../i18n";
import { ErrorText, Page } from "../components/layout";
import { useImportDraft } from "../import-draft";
import { readQrCodes } from "../qr";
import { useVault } from "../vault-context";

const SCAN_INTERVAL_MS = 250;

export function ScanScreen() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { setEntries } = useImportDraft();
  const { expectSystemUi } = useVault();
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    let stopped = false;
    // Google Authenticator transfers can span several QR codes. A code from
    // another transfer (other batch id or size) starts over.
    const batches = new Map<number, OtpParams[]>();
    let transfer: { id: number; size: number } | null = null;
    let lastInvalid = "";

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });

    function finish(entries: OtpParams[]) {
      stopped = true;
      setEntries(entries);
      void navigate({ to: "/add/confirm", replace: true });
    }

    async function scanFrame() {
      const element = video.current;
      if (stopped || !element || !context || element.readyState < 2) {
        if (!stopped) timer = window.setTimeout(scanFrame, SCAN_INTERVAL_MS);
        return;
      }
      let texts: string[] = [];
      try {
        canvas.width = element.videoWidth;
        canvas.height = element.videoHeight;
        context.drawImage(element, 0, 0);
        texts = await readQrCodes(context.getImageData(0, 0, canvas.width, canvas.height));
      } catch {
        // A frame that cannot be read (size 0 while the camera starts...):
        // try the next one.
      }
      // The user may have left the screen while the frame was decoded.
      if (stopped) return;
      for (const text of texts) {
        const result = parseImportText(text);
        if (result.batches.length > 0) {
          for (const batch of result.batches) {
            if (!transfer || transfer.id !== batch.batchId || transfer.size !== batch.batchSize) {
              transfer = { id: batch.batchId, size: batch.batchSize };
              batches.clear();
            }
            batches.set(batch.batchIndex, batch.entries);
          }
          const total = transfer?.size ?? 1;
          setProgress({ done: batches.size, total });
          if (batches.size >= total) {
            finish([...batches.keys()].sort((a, b) => a - b).flatMap((key) => batches.get(key) ?? []));
            return;
          }
        } else if (result.entries.length > 0) {
          finish(result.entries);
          return;
        } else if (text !== lastInvalid) {
          lastInvalid = text;
          setError("scan.notAnAccount");
        }
      }
      if (!stopped) timer = window.setTimeout(scanFrame, SCAN_INTERVAL_MS);
    }

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("scan.noCamera");
        return;
      }
      try {
        // The camera permission prompt may cover the app (Android).
        expectSystemUi();
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
      } catch {
        setError("scan.denied");
        return;
      }
      if (stopped) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      if (video.current) {
        video.current.srcObject = stream;
        await video.current.play().catch(() => undefined);
      }
      timer = window.setTimeout(scanFrame, SCAN_INTERVAL_MS);
    }

    void start();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [navigate, setEntries, expectSystemUi]);

  return (
    <Page title={t("scan.title")}>
      <div className="scanner">
        <video ref={video} muted playsInline aria-label={t("scan.videoLabel")} />
        <div className="scanner-frame" aria-hidden="true" />
      </div>
      <p className="muted">{t("scan.hint")}</p>
      {progress && (
        <p role="status">{t("scan.batchProgress", { done: progress.done, total: progress.total })}</p>
      )}
      <ErrorText>{error && t(error)}</ErrorText>
      {(error === "scan.denied" || error === "scan.noCamera") && (
        <Button fullWidth variant="bordered" color="neutral" onClick={() => void navigate({ to: "/add/manual" })}>
          {t("add.manual")}
        </Button>
      )}
    </Page>
  );
}
