import { Icon } from "./icon";
import { useEffect, useRef, type ReactNode } from "react";
import { useI18n } from "../../i18n";

interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}

/**
 * Bottom sheet on phones, centered dialog on larger screens. Built on the
 * native <dialog>, which handles focus trapping, Escape and the inert
 * background.
 */
export function Sheet({ open, onClose, title, children }: SheetProps) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      // Start on the sheet itself rather than ringing the close button.
      element.querySelector<HTMLElement>(".sheet-body")?.focus();
    }
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className="sheet"
      aria-labelledby="sheet-title"
      onClose={onClose}
      onClick={(event) => {
        // A click on the backdrop targets the dialog element itself.
        if (event.target === dialog.current) onClose();
      }}
    >
      {open && (
        <div className="sheet-body" tabIndex={-1}>
          <div className="sheet-header">
            <h2 id="sheet-title">{title}</h2>
            <button type="button" className="sheet-close" aria-label={t("common.close")} onClick={onClose}>
              <Icon name="close" />
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}
