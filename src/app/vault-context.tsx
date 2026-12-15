import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { mergeEntries, type Entry, type MergeResult } from "../core/entries";
import type { OtpParams } from "../core/otp";
import { parseVault, VaultSession, type UnlockedAccount } from "../core/vault";
import { platform, type ProtectionKind } from "../platform";
import { clearSettings, loadSettings, saveSettings, type Settings } from "./settings";

/** "error": the stored vault could not be read or parsed. */
export type VaultStatus = "loading" | "error" | "empty" | "locked" | "unlocked";

/**
 * How long the app may stay behind a system screen it opened itself (file
 * picker, save dialog, camera permission, device code prompt) before the
 * auto-lock applies.
 */
const SYSTEM_UI_GRACE_MS = 2 * 60 * 1000;

/** Web and desktop: lock after this long without keyboard, mouse or touch input. */
const IDLE_LOCK_MS = 5 * 60 * 1000;

interface VaultContextValue {
  status: VaultStatus;
  accounts: readonly UnlockedAccount[];
  protection: ProtectionKind | null;
  settings: Settings;
  updateSettings(patch: Partial<Settings>): void;
  create(kind: ProtectionKind): Promise<void>;
  /** Re-encrypts the accounts under a new protection, e.g. a passkey. */
  changeProtection(kind: ProtectionKind): Promise<void>;
  unlock(): Promise<void>;
  lock(): void;
  /** Reads the stored vault again, after a load error. */
  reload(): Promise<void>;
  /** Asks the key store again (biometrics, passkey...) before showing secrets. */
  confirmPresence(): Promise<void>;
  /**
   * Call right before opening a system screen (file picker, save dialog,
   * camera): leaving the app for it does not lock it, within a grace period.
   */
  expectSystemUi(): void;
  /** Adds entries, or updates the settings of accounts already present. */
  addEntries(params: OtpParams[]): Promise<Omit<MergeResult, "entries">>;
  renameEntry(id: string, issuer: string, account: string): Promise<void>;
  deleteEntry(id: string): Promise<void>;
  /** HOTP: increments and persists the counter, returns the counter to use. */
  nextHotpCounter(id: string): Promise<number>;
  readEntries(): Promise<Entry[]>;
  /** Deletes the vault and its keys. */
  reset(): Promise<void>;
}

const VaultContext = createContext<VaultContextValue | null>(null);

function protectionOf(serialized: string): ProtectionKind | null {
  const kid = parseVault(serialized).recipients[0]?.header.kid;
  return kid === "device" || kid === "passkey" || kid === "browser" ? kid : null;
}

export function VaultProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<VaultStatus>("loading");
  const [session, setSession] = useState<VaultSession | null>(null);
  const [accounts, setAccounts] = useState<readonly UnlockedAccount[]>([]);
  const [protection, setProtection] = useState<ProtectionKind | null>(null);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  /** The vault as last read or written: what the stored copy should be. */
  const serializedRef = useRef<string | null>(null);
  /** The open session, to ignore updates that finish after a lock. */
  const sessionRef = useRef<VaultSession | null>(null);
  /** Writes run one after the other, in the order the updates finished. */
  const writeQueue = useRef<Promise<unknown>>(Promise.resolve());
  const changingProtection = useRef(false);
  const systemUiUntil = useRef(0);

  const openSession = useCallback((opened: VaultSession | null) => {
    sessionRef.current = opened;
    setSession(opened);
    setAccounts(opened ? opened.accounts : []);
  }, []);

  /** Drops the session and shows what is stored now. */
  const load = useCallback(async () => {
    let stored: { serialized: string | null; kind: ProtectionKind | null } | null;
    try {
      const serialized = await platform.readVault();
      stored = { serialized, kind: serialized ? protectionOf(serialized) : null };
    } catch {
      stored = null;
    }
    openSession(null);
    serializedRef.current = stored?.serialized ?? null;
    setProtection(stored?.kind ?? null);
    if (!stored || (stored.serialized && !stored.kind)) {
      // Unreadable storage, or a vault no key store can open.
      setStatus("error");
    } else {
      setStatus(stored.serialized ? "locked" : "empty");
    }
  }, [openSession]);

  useEffect(() => {
    // load() only sets state once the storage read resolved.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // Another tab changed or deleted the vault: this one is outdated.
  useEffect(() => platform.onVaultChange(() => void load()), [load]);

  const lock = useCallback(() => {
    openSession(null);
    setStatus(serializedRef.current ? "locked" : "empty");
  }, [openSession]);

  // Desktop: the session locked or the computer went to sleep.
  useEffect(
    () =>
      platform.onLockRequest(() => {
        if (sessionRef.current) lock();
      }),
    [lock],
  );

  // Lock when the app stays in the background longer than the setting. Timers
  // do not run while a mobile app is suspended, so the elapsed time is also
  // checked when it comes back.
  useEffect(() => {
    if (status !== "unlocked") return;
    let timer: number | undefined;
    let hiddenAt: number | null = null;
    let allowedMs = 0;
    const onHide = () => {
      if (hiddenAt !== null) return;
      hiddenAt = Date.now();
      const systemUi = hiddenAt < systemUiUntil.current;
      allowedMs = systemUi ? Math.max(settings.lockAfterSeconds * 1000, SYSTEM_UI_GRACE_MS) : settings.lockAfterSeconds * 1000;
      if (allowedMs === 0) lock();
      else timer = window.setTimeout(lock, allowedMs);
    };
    const onShow = () => {
      window.clearTimeout(timer);
      systemUiUntil.current = 0;
      if (hiddenAt !== null && Date.now() - hiddenAt >= allowedMs) lock();
      hiddenAt = null;
    };
    const onVisibility = () => (document.hidden ? onHide() : onShow());
    document.addEventListener("visibilitychange", onVisibility);
    // Capacitor dispatches these when the native app is paused / resumed.
    document.addEventListener("pause", onHide);
    document.addEventListener("resume", onShow);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("pause", onHide);
      document.removeEventListener("resume", onShow);
    };
  }, [status, settings.lockAfterSeconds, lock]);

  // Web and desktop: a window can stay visible on an unattended computer, so
  // the vault also locks after a while without any input.
  useEffect(() => {
    if (status !== "unlocked" || platform.name === "android" || platform.name === "ios") return;
    let timer = window.setTimeout(lock, IDLE_LOCK_MS);
    const onActivity = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(lock, IDLE_LOCK_MS);
    };
    const events = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
    for (const name of events) window.addEventListener(name, onActivity, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, onActivity);
    };
  }, [status, lock]);

  /** Saves `serialized`, replacing the vault last read or written. */
  const write = useCallback((serialized: string) => {
    const done = writeQueue.current.then(async () => {
      await platform.writeVault(serialized, serializedRef.current);
      serializedRef.current = serialized;
    });
    writeQueue.current = done.catch(() => undefined);
    return done;
  }, []);

  /**
   * Saves the result of an update. If it fails, memory no longer matches the
   * storage (or another tab changed it): reload from storage, locked.
   */
  const persist = useCallback(
    async (current: VaultSession, serialized: string) => {
      try {
        await write(serialized);
      } catch (error) {
        await load();
        throw error;
      }
      if (sessionRef.current === current) setAccounts(current.accounts);
    },
    [write, load],
  );

  // Stable: the scanner effect depends on it.
  const expectSystemUi = useCallback(() => {
    systemUiUntil.current = Date.now() + SYSTEM_UI_GRACE_MS;
  }, []);

  const requireSession = useCallback((): VaultSession => {
    if (!session || sessionRef.current !== session) throw new Error("Vault is locked");
    if (changingProtection.current) throw new Error("Protection change in progress");
    return session;
  }, [session]);

  const value = useMemo<VaultContextValue>(
    () => ({
      status,
      accounts,
      protection,
      settings,

      updateSettings(patch) {
        setSettings((previous) => {
          const next = { ...previous, ...patch };
          saveSettings(next);
          return next;
        });
      },

      async create(kind) {
        const wrapper = await platform.keyStore(kind).createSlot();
        const { session: created, serialized } = await VaultSession.create([wrapper]);
        await write(serialized);
        setProtection(kind);
        openSession(created);
        setStatus("unlocked");
      },

      async changeProtection(kind) {
        const entries = await requireSession().readEntries();
        changingProtection.current = true;
        try {
          // A new vault with a fresh content key: the old key cannot be wrapped
          // again since it is not extractable. Nothing is changed if the
          // passkey prompt is cancelled or fails.
          const wrapper = await platform.keyStore(kind).createSlot();
          const { session: created, serialized } = await VaultSession.create([wrapper], entries);
          await write(serialized);
          const previous = protection;
          setProtection(kind);
          openSession(created);
          // Only once the new vault is saved: the old key is useless from now on.
          if (previous && previous !== kind) await platform.keyStore(previous).destroy();
        } finally {
          changingProtection.current = false;
        }
      },

      async unlock() {
        const serialized = serializedRef.current;
        if (!serialized || !protection) throw new Error("No vault");
        const opened = await VaultSession.unlock(serialized, (recipients) =>
          platform.keyStore(protection).unwrap(recipients),
        );
        // The vault may have been replaced while the prompt was open.
        if (serializedRef.current !== serialized) throw new Error("Vault changed");
        openSession(opened);
        setStatus("unlocked");
      },

      lock,

      reload: load,

      async confirmPresence() {
        const serialized = serializedRef.current;
        if (!serialized || !protection) throw new Error("No vault");
        // On Android the device code prompt is a separate screen.
        expectSystemUi();
        await platform.keyStore(protection).unwrap(parseVault(serialized).recipients);
      },

      expectSystemUi,

      async addEntries(params) {
        const current = requireSession();
        let result: MergeResult | undefined;
        const serialized = await current.update((entries) => {
          result = mergeEntries(entries, params);
          return result.entries;
        });
        await persist(current, serialized);
        const { added, updated, unchanged } = result!;
        return { added, updated, unchanged };
      },

      async renameEntry(id, issuer, account) {
        const current = requireSession();
        const serialized = await current.update((entries) =>
          entries.map((entry) =>
            entry.id === id ? { ...entry, params: { ...entry.params, issuer, account } } : entry,
          ),
        );
        await persist(current, serialized);
      },

      async deleteEntry(id) {
        const current = requireSession();
        const serialized = await current.update((entries) => entries.filter((entry) => entry.id !== id));
        await persist(current, serialized);
      },

      async nextHotpCounter(id) {
        const current = requireSession();
        let counter = -1;
        // The incremented counter is saved before the code is shown, so a code
        // is never displayed twice.
        const serialized = await current.update((entries) =>
          entries.map((entry) => {
            if (entry.id !== id || entry.params.type !== "hotp") return entry;
            counter = entry.params.counter;
            return { ...entry, params: { ...entry.params, counter: counter + 1 } };
          }),
        );
        if (counter < 0) throw new Error("Not an HOTP account");
        await persist(current, serialized);
        return counter;
      },

      readEntries() {
        return requireSession().readEntries();
      },

      async reset() {
        if (protection) await platform.keyStore(protection).destroy();
        await platform.deleteVault();
        clearSettings();
        serializedRef.current = null;
        setSettings(loadSettings());
        openSession(null);
        setProtection(null);
        setStatus("empty");
      },
    }),
    [status, accounts, protection, settings, lock, load, write, persist, requireSession, openSession, expectSystemUi],
  );

  return <VaultContext value={value}>{children}</VaultContext>;
}

export function useVault(): VaultContextValue {
  const context = useContext(VaultContext);
  if (!context) throw new Error("useVault outside VaultProvider");
  return context;
}
