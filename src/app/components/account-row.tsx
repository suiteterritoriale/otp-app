import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { hotp, totp, totpCounter, totpRemaining } from "../../core/otp";
import type { UnlockedAccount } from "../../core/vault";
import { useI18n, type Translate } from "../../i18n";
import { platform } from "../../platform";
import { CLIPBOARD_CLEAR_SECONDS } from "../settings";
import { useVault } from "../vault-context";
import { Icon } from "./icon";
import { useToast } from "./toast";

export const EXPIRING_SECONDS = 5;

/** "123456" -> "123 456", "12345678" -> "1234 5678". */
export function groupCode(code: string): string {
  const half = Math.floor(code.length / 2);
  return `${code.slice(0, half)} ${code.slice(half)}`;
}

/** The code as shown: grouped digits, or 5 Steam characters as one word. */
export function displayCode(account: { steam?: boolean }, code: string | null): string {
  if (!code) return account.steam ? "•••••" : "••• •••";
  return account.steam ? code : groupCode(code);
}

/** Spaced digits so screen readers read them one by one. */
export function spokenCode(code: string): string {
  return code.split("").join(" ");
}

/** Screen reader text for a TOTP code and the seconds it stays valid. */
export function totpCodeLabel(t: Translate, code: string, remaining: number): string {
  return t(remaining === 1 ? "accounts.codeLabelOneSecond" : "accounts.codeLabel", {
    code: spokenCode(code),
    seconds: remaining,
  });
}

export function accountLabel(account: UnlockedAccount): { title: string; subtitle: string } {
  return account.issuer
    ? { title: account.issuer, subtitle: account.account }
    : { title: account.account, subtitle: "" };
}

/**
 * Thin bar emptying until the code changes, red in the last seconds. Without
 * `remaining` (HOTP) it is a plain separator.
 */
export function CodeProgress({ remaining, period }: { remaining?: number; period?: number }) {
  const timed = remaining !== undefined && period !== undefined;
  const expiring = timed && remaining <= EXPIRING_SECONDS;
  return (
    <span className={`code-progress${expiring ? " code-progress--expiring" : ""}`} aria-hidden="true">
      {timed && <span className="code-progress-fill" style={{ width: `${(remaining / period) * 100}%` }} />}
    </span>
  );
}

/** Size class: 6-digit codes are shown a bit larger than 7 or 8 digits. */
export function codeClass(digits: number, expiring: boolean): string {
  return `account-code${digits <= 6 ? " account-code--short" : ""}${expiring ? " account-code--expiring" : ""}`;
}

/** Current TOTP code, recomputed at each period boundary. */
export function useTotpCode(account: UnlockedAccount, now: number): string | null {
  const [code, setCode] = useState<string | null>(null);
  const isTotp = account.type === "totp";
  const counter = isTotp ? totpCounter(now, account.period) : 0;

  useEffect(() => {
    if (!isTotp) return;
    let cancelled = false;
    void totp(account.key, counter * account.period, account.period, account.digits, account.steam).then((value) => {
      if (!cancelled) setCode(value);
    });
    return () => {
      cancelled = true;
    };
  }, [isTotp, account.key, account.period, account.digits, account.steam, counter]);

  return code;
}

/**
 * Copies the current TOTP code, or generates and copies the next HOTP code.
 * `copyNextHotp` must be called directly from the click handler: the copy
 * starts within the user gesture, as Safari requires.
 */
export function useCopyCode(account: UnlockedAccount) {
  const { t } = useI18n();
  const toast = useToast();
  const { nextHotpCounter } = useVault();
  const generating = useRef(false);

  async function copy(value: string | Promise<string>) {
    try {
      await platform.copySensitive(value, CLIPBOARD_CLEAR_SECONDS);
      toast(t("accounts.copied"));
    } catch {
      toast(t("accounts.copyFailed"));
    }
  }

  /** Resolves to the new code, or null if it could not be generated. */
  async function copyNextHotp(): Promise<string | null> {
    // Each tap uses up a counter value: ignore taps while one is in progress.
    if (generating.current) return null;
    generating.current = true;
    try {
      const code = nextHotpCounter(account.id).then((used) => hotp(account.key, used, account.digits));
      const copied = copy(code);
      const value = await code;
      await copied;
      return value;
    } catch {
      toast(t("errors.generic"));
      return null;
    } finally {
      generating.current = false;
    }
  }

  return { copy, copyNextHotp };
}

interface AccountRowProps {
  account: UnlockedAccount;
  now: number;
}

export function AccountRow({ account, now }: AccountRowProps) {
  const { t } = useI18n();
  const totpCode = useTotpCode(account, now);
  const { copy, copyNextHotp } = useCopyCode(account);
  const [hotpCode, setHotpCode] = useState<string | null>(null);

  const isTotp = account.type === "totp";
  const remaining = isTotp ? totpRemaining(now, account.period) : 0;
  const expiring = isTotp && remaining <= EXPIRING_SECONDS;
  const code = isTotp ? totpCode : hotpCode;
  const { title, subtitle } = accountLabel(account);

  async function onActivate() {
    if (isTotp) {
      if (totpCode) await copy(totpCode);
      return;
    }
    const value = await copyNextHotp();
    if (value) setHotpCode(value);
  }

  let description: string;
  if (!code) {
    description = t("accounts.hotpHint");
  } else if (isTotp) {
    description = totpCodeLabel(t, code, remaining);
  } else {
    description = t("accounts.hotpCodeLabel", { code: spokenCode(code) });
  }

  return (
    <li className="account">
      <button
        type="button"
        className="account-row"
        onClick={() => void onActivate()}
        aria-label={`${title} ${subtitle}, ${description}`}
      >
        <span className="account-labels" aria-hidden="true">
          <div className="account-issuer">{title}</div>
          {subtitle && <div className="account-name">{subtitle}</div>}
        </span>
        <span className={codeClass(account.digits, expiring)} aria-hidden="true">
          {displayCode(account, code)}
        </span>
        {!isTotp && <Icon name="refresh" className="account-refresh" aria-hidden="true" />}
      </button>
      <Link
        to="/accounts/$id"
        params={{ id: account.id }}
        className="account-more"
        aria-label={t("accounts.details", { name: title })}
      >
        <Icon name="chevron_right" />
      </Link>
      {isTotp ? <CodeProgress remaining={remaining} period={account.period} /> : <CodeProgress />}
    </li>
  );
}
