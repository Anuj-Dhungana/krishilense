import HomeClient from "./home-client";
import { Suspense } from "react";
import { unstable_cache } from "next/cache";
import { db } from "../db";
import * as schema from "../db/schema";
import { eq, and, desc } from "drizzle-orm";

export const dynamic = "force-dynamic";

// Nepali category names as stored in the DB — used for URL params and server-side filtering
const CATEGORIES_NE = [
  "तरकारी",
  "खाद्यान्न बाली",
  "दुग्धजन्य",
  "मासु",
  "फलफूल",
  "मसला बाली",
  "सागपात",
  "च्याउ खेती",
  "कन्दमुल बाली",
  "कोसे / दाल बाली",
  "माछा",
];

// The "all" sentinel stored in URLs
const ALL_SENTINEL = "all";

// Cache the static 3-table markets query for 24 hours (revalidate: 86400)
// Wholesale markets change rarely, saving redundant Neon joins on every homepage view
const getCachedMarketsList = unstable_cache(
  async () => {
    return await db
      .select({
        id: schema.markets.id,
        public_slug: schema.markets.publicSlug,
        name_ne: schema.markets.nameNe,
        name_en: schema.markets.nameEn,
        district: {
          name_ne: schema.administrativeDistricts.nameNe,
          name_en: schema.administrativeDistricts.nameEn,
        },
      })
      .from(schema.markets)
      .innerJoin(schema.municipalities, eq(schema.markets.municipalityId, schema.municipalities.id))
      .innerJoin(schema.administrativeDistricts, eq(schema.municipalities.districtId, schema.administrativeDistricts.id))
      .orderBy(schema.markets.id);
  },
  ["all-markets-list"],
  { revalidate: 86400, tags: ["markets"] }
);

type HomeProps = {
  searchParams: Promise<{ market?: string; category?: string; date?: string }>;
};

export default function Home(props: HomeProps) {
  return (
    <Suspense fallback={<HomeSkeleton />}>
      <HomeContent {...props} />
    </Suspense>
  );
}

async function HomeContent({
  searchParams,
}: HomeProps) {
  const { market: urlMarket, category: urlCategory, date: urlDate } = await searchParams;
  const activeMarketSlug = urlMarket || "kalimati";
  // Category param in URL is either "all" or a Nepali category string
  const activeCategory = urlCategory || ALL_SENTINEL;

  // 1. Get All Markets (cached)
  const marketsList = await getCachedMarketsList();

  // 2. Identify active market
  const currentMarket = marketsList.find((m) => m.public_slug === activeMarketSlug) || marketsList[0];
  const marketId = currentMarket?.id || 1;

  // 3. Find the single latest available date for this market
  const dateQuery = await db
    .select({
      dateAd: schema.canonicalDailyMarketPrices.dateAd,
      bsYear: schema.canonicalDailyMarketPrices.bsYear,
      bsMonth: schema.canonicalDailyMarketPrices.bsMonth,
      bsDay: schema.canonicalDailyMarketPrices.bsDay,
      createdAt: schema.canonicalDailyMarketPrices.createdAt,
    })
    .from(schema.canonicalDailyMarketPrices)
    .where(
      urlDate
        ? and(
            eq(schema.canonicalDailyMarketPrices.marketId, marketId),
            eq(schema.canonicalDailyMarketPrices.dateAd, urlDate),
            eq(schema.canonicalDailyMarketPrices.isCurrent, true)
          )
        : and(
            eq(schema.canonicalDailyMarketPrices.marketId, marketId),
            eq(schema.canonicalDailyMarketPrices.isCurrent, true)
          )
    )
    .orderBy(
      desc(schema.canonicalDailyMarketPrices.dateAd),
      desc(schema.canonicalDailyMarketPrices.createdAt)
    )
    .limit(1);

  const latestDateAd = dateQuery[0]?.dateAd;
  const dateInfo = dateQuery[0] ? {
    date_ad: dateQuery[0].dateAd,
    bs_date: `${dateQuery[0].bsYear}-${String(dateQuery[0].bsMonth).padStart(2, "0")}-${String(dateQuery[0].bsDay).padStart(2, "0")}`,
    updated_at: dateQuery[0].createdAt.toISOString(),
  } : null;

  // 4. Query commodities for this market and this specific latest date
  type PriceRow = {
    id: number;
    commodity_code: string;
    commodity_name_en: string;
    commodity_name_ne: string;
    category_ne: string;
    canonical_unit: string;
    image_url: string | null;
    min_price: string;
    max_price: string;
    representative_price: string;
    source_system: string;
    source_label: string | null;
  };

  let rawPrices: PriceRow[] = [];
  if (latestDateAd) {
    rawPrices = await db
      .select({
        id: schema.canonicalDailyMarketPrices.id,
        commodity_code: schema.ampisCommodities.code,
        commodity_name_en: schema.ampisCommodities.nameEn,
        commodity_name_ne: schema.ampisCommodities.nameNe,
        category_ne: schema.ampisCommodities.categoryNe,
        canonical_unit: schema.canonicalDailyMarketPrices.canonicalUnit,
        image_url: schema.ampisCommodities.imageUrl,
        min_price: schema.canonicalDailyMarketPrices.minPrice,
        max_price: schema.canonicalDailyMarketPrices.maxPrice,
        representative_price: schema.canonicalDailyMarketPrices.representativePrice,
        source_system: schema.canonicalDailyMarketPrices.sourceSystem,
        source_label: schema.canonicalDailyMarketPrices.sourceLabel,
      })
      .from(schema.canonicalDailyMarketPrices)
      .innerJoin(schema.ampisCommodities, eq(schema.canonicalDailyMarketPrices.ampisCommodityId, schema.ampisCommodities.id))
      .where(and(
        eq(schema.canonicalDailyMarketPrices.marketId, marketId),
        eq(schema.canonicalDailyMarketPrices.dateAd, latestDateAd),
        eq(schema.canonicalDailyMarketPrices.isCurrent, true)
      ))
      .orderBy(schema.ampisCommodities.categoryNe, schema.ampisCommodities.code);
  }

  // 5. Compute category counts
  const categoryCounts = new Map<string, number>();
  for (const item of rawPrices) {
    const cat = item.category_ne?.trim();
    if (cat) categoryCounts.set(cat, (categoryCounts.get(cat) || 0) + 1);
  }

  // Keep every known category visible, even when the selected market has no
  // price row for it on the current date.
  const categoryPills = [
    { labelNe: ALL_SENTINEL, count: rawPrices.length },
    ...CATEGORIES_NE
      .map((cat) => ({ labelNe: cat, count: categoryCounts.get(cat) || 0 })),
    // Any categories in DB not in our known list
    ...Array.from(categoryCounts.keys())
      .filter((cat) => !CATEGORIES_NE.includes(cat))
      .map((cat) => ({ labelNe: cat, count: categoryCounts.get(cat)! })),
  ];

  return (
    <HomeClient
      marketsList={marketsList}
      activeMarketSlug={activeMarketSlug}
      activeCategory={activeCategory}
      currentMarket={currentMarket ?? null}
      dateInfo={dateInfo}
      categoryPills={categoryPills}
      initialPrices={rawPrices}
    />
  );
}

function HomeSkeleton() {
  return (
    <main
      className="mx-auto max-w-6xl space-y-6 px-4 py-8"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">Loading market prices</span>

      <section className="h-40 animate-pulse rounded-xl border border-emerald-100 bg-emerald-50 p-6" aria-hidden="true">
        <div className="h-3 w-48 rounded bg-emerald-200" />
        <div className="mt-5 h-8 w-2/3 rounded bg-emerald-200" />
        <div className="mt-4 h-4 w-1/3 rounded bg-emerald-200" />
      </section>

      <section className="grid animate-pulse grid-cols-2 gap-3 lg:grid-cols-5" aria-hidden="true">
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="h-28 rounded-xl border border-slate-200 bg-white p-4">
            <div className="h-3 w-2/3 rounded bg-slate-200" />
            <div className="mt-4 h-6 w-1/2 rounded bg-slate-200" />
            <div className="mt-3 h-3 w-3/4 rounded bg-slate-200" />
          </div>
        ))}
      </section>

      <section className="animate-pulse rounded-xl border border-slate-200 bg-white p-3" aria-hidden="true">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="h-10 rounded-lg bg-slate-200" />
          ))}
        </div>
      </section>

      <section className="animate-pulse overflow-hidden rounded-xl border border-slate-200 bg-white" aria-hidden="true">
        <div className="h-11 border-b border-slate-200 bg-slate-100" />
        {Array.from({ length: 7 }, (_, index) => (
          <div key={index} className="flex h-[72px] items-center gap-4 border-b border-slate-100 px-4 last:border-b-0">
            <div className="h-12 w-12 shrink-0 rounded-lg bg-slate-200" />
            <div className="flex-1 space-y-2">
              <div className="h-4 w-1/2 rounded bg-slate-200" />
              <div className="h-3 w-1/3 rounded bg-slate-200" />
            </div>
            <div className="hidden h-4 w-20 rounded bg-slate-200 sm:block" />
            <div className="h-4 w-20 rounded bg-slate-200" />
            <div className="hidden h-4 w-20 rounded bg-slate-200 md:block" />
            <div className="hidden h-4 w-20 rounded bg-slate-200 lg:block" />
          </div>
        ))}
      </section>
    </main>
  );
}