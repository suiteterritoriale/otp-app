import { Icon } from "./icon";
import { Link, type LinkProps } from "@tanstack/react-router";
import type { ReactNode } from "react";

interface ItemContentProps {
  icon: string;
  label: ReactNode;
  description?: ReactNode;
  trailing?: ReactNode;
}

function ItemContent({ icon, label, description, trailing }: ItemContentProps) {
  return (
    <>
      <Icon name={icon} className="list-item-icon" />
      <span className="list-item-text">
        {label}
        {description && <span className="list-item-description">{description}</span>}
      </span>
      {trailing && <span className="list-item-trailing">{trailing}</span>}
    </>
  );
}

export function List({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ul className="list" aria-label={label}>
      {children}
    </ul>
  );
}

interface ListButtonProps extends ItemContentProps {
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** The selected option of a list of choices, announced by screen readers. */
  selected?: boolean;
  testId?: string;
}

export function ListButton({ onClick, danger, disabled, selected, testId, ...content }: ListButtonProps) {
  return (
    <li>
      <button
        type="button"
        className={`list-item${danger ? " list-item--danger" : ""}`}
        onClick={onClick}
        disabled={disabled}
        aria-disabled={disabled}
        aria-current={selected ? "true" : undefined}
        data-testid={testId}
      >
        <ItemContent {...content} />
      </button>
    </li>
  );
}

export function ListLink({ icon, label, description, ...link }: Omit<ItemContentProps, "trailing"> & LinkProps) {
  return (
    <li>
      <Link {...link} className="list-item">
        <ItemContent icon={icon} label={label} description={description} trailing={<Icon name="chevron_right" />} />
      </Link>
    </li>
  );
}

/**
 * External link. Capacitor opens target="_blank" links in the system browser
 * (Safari, or the default browser on Android); the app itself stays offline.
 */
export function ListExternalLink({ icon, label, description, href }: Omit<ItemContentProps, "trailing"> & { href: string }) {
  return (
    <li>
      <a className="list-item" href={href} target="_blank" rel="noopener noreferrer">
        <ItemContent icon={icon} label={label} description={description} trailing={<Icon name="open_in_new" />} />
      </a>
    </li>
  );
}
