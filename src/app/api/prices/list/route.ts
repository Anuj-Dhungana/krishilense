import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../../../../db";
import * as schema from "../../../../db/schema";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const marketSlug = searchParams.get("market") || "kalimati";
    const requestedDate = searchParams.get("date");

    if (requestedDate && !/^\d{4}-\d{2}-\d{2}$/u.test(requestedDate)) {
      return NextResponse.json({ success: false, error: "Invalid date" }, { status: 400 });
    }

    const [market] = await db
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
      .innerJoin(
        schema.municipalities,
        eq(schema.markets.municipalityId, schema.municipalities.id)
      )
      .innerJoin(
        schema.administrativeDistricts,
        eq(schema.municipalities.districtId, schema.administrativeDistricts.id)
      )
      .where(eq(schema.markets.publicSlug, marketSlug))
      .limit(1);

    if (!market) {
      return NextResponse.json({ success: false, error: "Market not found" }, { status: 404 });
    }

    const dateConditions = [
      eq(schema.canonicalDailyMarketPrices.marketId, market.id),
      eq(schema.canonicalDailyMarketPrices.isCurrent, true),
    ];
    if (requestedDate) {
      dateConditions.push(eq(schema.canonicalDailyMarketPrices.dateAd, requestedDate));
    }

    const [dateRow] = await db
      .select({
        dateAd: schema.canonicalDailyMarketPrices.dateAd,
        bsYear: schema.canonicalDailyMarketPrices.bsYear,
        bsMonth: schema.canonicalDailyMarketPrices.bsMonth,
        bsDay: schema.canonicalDailyMarketPrices.bsDay,
        createdAt: schema.canonicalDailyMarketPrices.createdAt,
      })
      .from(schema.canonicalDailyMarketPrices)
      .where(and(...dateConditions))
      .orderBy(
        desc(schema.canonicalDailyMarketPrices.dateAd),
        desc(schema.canonicalDailyMarketPrices.createdAt)
      )
      .limit(1);

    const prices = dateRow
      ? await db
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
          })
          .from(schema.canonicalDailyMarketPrices)
          .innerJoin(
            schema.ampisCommodities,
            eq(
              schema.canonicalDailyMarketPrices.ampisCommodityId,
              schema.ampisCommodities.id
            )
          )
          .where(and(
            eq(schema.canonicalDailyMarketPrices.marketId, market.id),
            eq(schema.canonicalDailyMarketPrices.dateAd, dateRow.dateAd),
            eq(schema.canonicalDailyMarketPrices.isCurrent, true)
          ))
          .orderBy(
            schema.ampisCommodities.categoryNe,
            schema.ampisCommodities.code
          )
      : [];

    return NextResponse.json({
      success: true,
      market,
      dateInfo: dateRow
        ? {
            date_ad: dateRow.dateAd,
            bs_date: `${dateRow.bsYear}-${String(dateRow.bsMonth).padStart(2, "0")}-${String(dateRow.bsDay).padStart(2, "0")}`,
            updated_at: dateRow.createdAt.toISOString(),
          }
        : null,
      prices,
    });
  } catch (error: unknown) {
    console.error("Failed to fetch filtered market prices:", error);
    return NextResponse.json(
      { success: false, error: "Internal Server Error" },
      { status: 500 }
    );
  }
}
