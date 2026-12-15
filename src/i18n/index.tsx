// Small typed translation helper. French and English only; the English
// dictionary is the source of keys and the French one must match it.

import { createContext, useContext, type ReactNode } from "react";
import { en, type MessageKey } from "./en";
import { fr } from "./fr";

export type Language = "fr" | "en";
export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

const dictionaries: Record<Language, Record<MessageKey, string>> = { en, fr };

export function detectLanguage(): Language {
  const preferred = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const tag of preferred) {
    const base = tag.toLowerCase().split("-")[0];
    if (base === "fr" || base === "en") return base;
  }
  return "fr";
}

export function makeTranslate(language: Language): Translate {
  const dictionary = dictionaries[language];
  return (key, params) =>
    dictionary[key].replace(/\{(\w+)\}/g, (match, name: string) =>
      params && name in params ? String(params[name]) : match,
    );
}

const I18nContext = createContext<{ language: Language; t: Translate } | null>(null);

export function I18nProvider({ language, children }: { language: Language; children: ReactNode }) {
  return <I18nContext value={{ language, t: makeTranslate(language) }}>{children}</I18nContext>;
}

export function useI18n(): { language: Language; t: Translate } {
  const context = useContext(I18nContext);
  if (!context) throw new Error("useI18n outside I18nProvider");
  return context;
}

export type { MessageKey };
