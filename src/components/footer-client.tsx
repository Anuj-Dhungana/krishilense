"use client";

import Link from "next/link";
import { BarChart3, BookOpen, Sprout, Store, TrendingUp, Wheat } from "lucide-react";
import { useLanguage } from "../lib/i18n";

const exploreLinks = [
  { href: "/", key: "nav_daily_market" as const, icon: Store },
  { href: "/plan", key: "nav_what_to_grow" as const, icon: Sprout },
  { href: "/charts", key: "nav_charts" as const, icon: TrendingUp },
  { href: "/compare", key: "nav_comparison" as const, icon: BarChart3 },
  { href: "/methodology", key: "nav_methodology" as const, icon: BookOpen },
];

const sources = [
  { href: "https://ampis.gov.np", key: "footer_source_ampis" as const },
  { href: "https://kalimatimarket.gov.np", key: "footer_source_kalimati" as const },
  { href: "/methodology", key: "footer_source_aitc" as const },
];

export default function FooterClient() {
  const { t } = useLanguage();

  return (
    <footer className="relative mt-auto overflow-hidden border-t border-emerald-900 bg-emerald-950 text-emerald-50">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-emerald-700/20 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-20 -left-10 h-56 w-56 rounded-full bg-amber-400/10 blur-3xl"
      />

      <div className="relative mx-auto grid max-w-[1440px] gap-10 px-4 py-12 sm:px-6 lg:grid-cols-12 lg:px-8 lg:py-14">
        <div className="lg:col-span-5">
          <Link href="/" className="inline-flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-800 text-amber-300 ring-1 ring-emerald-700">
              <Wheat className="h-6 w-6" aria-hidden="true" />
            </span>
            <span>
              <span className="block text-lg font-extrabold tracking-tight text-white">
                {t("brand_name")}
              </span>
              <span className="mt-0.5 block max-w-sm text-sm leading-snug text-emerald-200/80">
                {t("brand_tagline")}
              </span>
            </span>
          </Link>
          <p className="mt-5 max-w-md text-sm leading-relaxed text-emerald-100/75">
            {t("footer_source")}
          </p>
        </div>

        <div className="lg:col-span-3">
          <h2 className="text-xs font-bold uppercase tracking-[0.18em] text-amber-300/90">
            {t("footer_explore")}
          </h2>
          <ul className="mt-4 space-y-2">
            {exploreLinks.map((link) => {
              const Icon = link.icon;
              return (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="group inline-flex items-center gap-2.5 rounded-lg text-sm text-emerald-100/85 transition-colors hover:text-white"
                  >
                    <Icon className="h-4 w-4 text-emerald-400 transition-colors group-hover:text-amber-300" aria-hidden="true" />
                    {t(link.key)}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="lg:col-span-4">
          <h2 className="text-xs font-bold uppercase tracking-[0.18em] text-amber-300/90">
            {t("footer_sources_title")}
          </h2>
          <ul className="mt-4 space-y-2.5">
            {sources.map((source) => {
              const external = source.href.startsWith("http");
              return (
                <li key={source.key}>
                  <a
                    href={source.href}
                    {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
                    className="text-sm text-emerald-100/85 underline-offset-4 transition-colors hover:text-white hover:underline"
                  >
                    {t(source.key)}
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      <div className="relative border-t border-emerald-800/80">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-2 px-4 py-4 text-xs text-emerald-300/80 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <p>{t("footer_rights")}</p>
          <p>{t("footer_version")}</p>
        </div>
      </div>
    </footer>
  );
}
