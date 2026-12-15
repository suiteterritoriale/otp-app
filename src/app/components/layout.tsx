import { useRouter } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import logoUrl from "../../assets/logo.svg";
import { useI18n } from "../../i18n";
import { Icon } from "./icon";

export function Logo({ className }: { className?: string }) {
  return <img className={className} src={logoUrl} alt="" />;
}

/** Logo and app name, as in the other La Suite territoriale apps. */
export function Brand() {
  const { t } = useI18n();
  return (
    <span className="brand">
      <Logo className="brand-logo" />
      <span className="brand-name">{t("app.name")}</span>
    </span>
  );
}

interface LabeledButtonProps {
  icon: string;
  label: string;
  onClick?: () => void;
  primary?: boolean;
  testId?: string;
}

/**
 * Icon with a visible text label: the app is meant for people who may not
 * recognize icons on their own.
 */
export function LabeledButton({ icon, label, onClick, primary, testId }: LabeledButtonProps) {
  return (
    <button
      type="button"
      className={`labeled-button${primary ? " labeled-button--primary" : ""}`}
      onClick={onClick}
      data-testid={testId}
    >
      <Icon name={icon} />
      <span>{label}</span>
    </button>
  );
}

/** The main call to action of a screen: large icon, large text. */
export function BigActionButton({
  icon,
  label,
  description,
  onClick,
  testId,
}: {
  icon: string;
  label: string;
  description?: string;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button type="button" className="big-action" onClick={onClick} data-testid={testId}>
      <Icon name={icon} />
      <span className="big-action-text">
        <span className="big-action-label">{label}</span>
        {description && <span className="big-action-description">{description}</span>}
      </span>
    </button>
  );
}

export function BackButton() {
  const { t } = useI18n();
  const router = useRouter();
  return <LabeledButton icon="arrow_back" label={t("common.back")} onClick={() => router.history.back()} />;
}

interface PageProps {
  /** Page heading, also used as the document title. */
  title: string;
  /** Hides the visible heading (it stays available to screen readers). */
  hideTitle?: boolean;
  subtitle?: ReactNode;
  /** Shows a back button above the title (default). */
  back?: boolean;
  /** Bar fixed at the bottom of the screen, for the main actions. */
  bottom?: ReactNode;
  children: ReactNode;
}

export function Page({ title, hideTitle, subtitle, back = true, bottom, children }: PageProps) {
  const { t } = useI18n();

  useEffect(() => {
    document.title = `${title} - ${t("app.name")}`;
  }, [title, t]);

  return (
    <>
      <header className="topbar">
        <Brand />
      </header>
      <main className={`page${bottom ? "" : " page--no-actions"}`} id="main">
        {back && (
          <div>
            <BackButton />
          </div>
        )}
        <h1 className={hideTitle ? "visually-hidden" : "page-title"}>{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
        {children}
      </main>
      {bottom && (
        <nav className="bottom-bar" aria-label={t("common.actions")}>
          {bottom}
        </nav>
      )}
    </>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p className="error-text" role="alert">
      {children}
    </p>
  );
}
