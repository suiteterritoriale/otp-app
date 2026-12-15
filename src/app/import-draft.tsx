import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { OtpParams } from "../core/otp";
import { useVault } from "./vault-context";

// Accounts parsed from a scan, a file or a paste, waiting for the user to
// confirm them. Kept in memory only, and dropped when the vault locks.

interface ImportDraft {
  entries: OtpParams[];
  /** Lines or codes that looked like accounts but could not be read. */
  skipped: number;
  setEntries(entries: OtpParams[], skipped?: number): void;
}

const ImportDraftContext = createContext<ImportDraft | null>(null);

export function ImportDraftProvider({ children }: { children: ReactNode }) {
  const { status } = useVault();
  // A new provider, so an empty draft, each time the vault locks or unlocks.
  return <DraftState key={status === "unlocked" ? "unlocked" : "locked"}>{children}</DraftState>;
}

function DraftState({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState<{ entries: OtpParams[]; skipped: number }>({ entries: [], skipped: 0 });

  // Stable, the scanner effect depends on it.
  const setEntries = useCallback((entries: OtpParams[], skipped = 0) => setDraft({ entries, skipped }), []);
  const value = useMemo(() => ({ ...draft, setEntries }), [draft, setEntries]);

  return <ImportDraftContext value={value}>{children}</ImportDraftContext>;
}

export function useImportDraft(): ImportDraft {
  const context = useContext(ImportDraftContext);
  if (!context) throw new Error("useImportDraft outside ImportDraftProvider");
  return context;
}
