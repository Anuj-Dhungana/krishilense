"use client";

import React, { createContext, useContext, useEffect, useCallback, useSyncExternalStore } from "react";
import { type Language, translations, type TranslationKey } from "./translations";
import {
  toNepaliNumerals,
  formatPrice as formatPriceUtil,
  formatCount as formatCountUtil,
  formatPct as formatPctUtil,
  formatDate as formatDateUtil,
} from "./numerals";

const STORAGE_KEY = "krishilens-lang";
const LANG_EVENT = "krishilens-lang-change";
const DEFAULT_LANG: Language = "en";

function subscribeLang(callback: () => void): () => void {
  window.addEventListener("storage", callback);
  window.addEventListener(LANG_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(LANG_EVENT, callback);
  };
}

function getClientLang(): Language {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === "ne" || saved === "en" ? saved : DEFAULT_LANG;
  } catch {
    return DEFAULT_LANG;
  }
}

function getServerLang(): Language {
  return DEFAULT_LANG;
}

interface LanguageContextValue {
  lang: Language;
  setLang: (lang: Language) => void;
  t: (key: TranslationKey) => string;
  toggleLang: () => void;
  formatPrice: (value: number | string | null | undefined, digits?: number) => string;
  formatCount: (value: number | string | null | undefined) => string;
  formatPct: (value: number | string | null | undefined, digits?: number) => string;
  formatDate: (dateStr: string | null | undefined) => string;
  formatNum: (value: string | number | null | undefined) => string;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const activeLang = useSyncExternalStore(subscribeLang, getClientLang, getServerLang);

  useEffect(() => {
    document.documentElement.lang = activeLang;
  }, [activeLang]);

  const setLang = useCallback((newLang: Language) => {
    try {
      localStorage.setItem(STORAGE_KEY, newLang);
    } catch {
      // Ignore storage errors in restricted environments
    }
    document.documentElement.lang = newLang;
    window.dispatchEvent(new Event(LANG_EVENT));
  }, []);

  const toggleLang = useCallback(() => {
    setLang(activeLang === "ne" ? "en" : "ne");
  }, [activeLang, setLang]);

  const t = useCallback(
    (key: TranslationKey): string => {
      const entry = translations[key];
      if (!entry) return key;
      return entry[activeLang] || entry.en || key;
    },
    [activeLang]
  );

  const formatPrice = useCallback(
    (value: number | string | null | undefined, digits = 2) =>
      formatPriceUtil(value, activeLang, digits),
    [activeLang]
  );

  const formatCount = useCallback(
    (value: number | string | null | undefined) =>
      formatCountUtil(value, activeLang),
    [activeLang]
  );

  const formatPct = useCallback(
    (value: number | string | null | undefined, digits = 2) =>
      formatPctUtil(value, activeLang, digits),
    [activeLang]
  );

  const formatDate = useCallback(
    (dateStr: string | null | undefined) =>
      formatDateUtil(dateStr, activeLang),
    [activeLang]
  );

  const formatNum = useCallback(
    (value: string | number | null | undefined) =>
      activeLang === "ne" ? toNepaliNumerals(value) : String(value ?? ""),
    [activeLang]
  );

  const contextValue: LanguageContextValue = {
    lang: activeLang,
    setLang,
    t,
    toggleLang,
    formatPrice,
    formatCount,
    formatPct,
    formatDate,
    formatNum,
  };

  return (
    <LanguageContext.Provider value={contextValue}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    throw new Error("useLanguage must be used within a LanguageProvider");
  }
  return ctx;
}
