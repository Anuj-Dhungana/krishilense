import { createHash } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import NepaliDate from "nepali-date-converter";
import { db, getWorkerDb } from "../../../../db";
import * as schema from "../../../../db/schema";
import {
  applyAdminSecurityHeaders,
  requireAdminSession,
  verifySameOrigin,
} from "../../../../lib/admin-auth";
import { adminPriceCreateSchema } from "../../../../lib/admin-validation";

export const dynamic = "force-dynamic";

function getNepalDate() {
  const now = new Date();
  const dateAd = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kathmandu",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const [y, m, d] = dateAd.split("-").map(Number);
  const bsDate = new NepaliDate(new Date(y, m - 1, d, 12, 0, 0));
  return {
    now,
    dateAd,
    bsYear: bsDate.getYear(),
    bsMonth: bsDate.getMonth() + 1,
    bsDay: bsDate.getDate(),
  };
}

export async function GET(request: NextRequest) {
  const auth = await requireAdminSession(request);
  if (!auth.ok) {
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    );
  }

  try {
    const today = getNepalDate();
    const [markets, commodities, prices] = await Promise.all([
      db
        .select({
          id: schema.markets.id,
          slug: schema.markets.publicSlug,
          nameNe: schema.markets.nameNe,
          nameEn: schema.markets.nameEn,
        })
        .from(schema.markets)
        .orderBy(asc(schema.markets.nameEn)),
      db
        .select({
          id: schema.ampisCommodities.id,
          code: schema.ampisCommodities.code,
          nameNe: schema.ampisCommodities.nameNe,
          nameEn: schema.ampisCommodities.nameEn,
          categoryNe: schema.ampisCommodities.categoryNe,
          canonicalUnit: schema.ampisCommodities.canonicalUnit,
        })
        .from(schema.ampisCommodities)
        .orderBy(
          asc(schema.ampisCommodities.categoryNe),
          asc(schema.ampisCommodities.nameEn)
        ),
      db
        .select({
          marketId: schema.canonicalDailyMarketPrices.marketId,
          commodityCode: schema.ampisCommodities.code,
          minPrice: schema.canonicalDailyMarketPrices.minPrice,
          maxPrice: schema.canonicalDailyMarketPrices.maxPrice,
          representativePrice: schema.canonicalDailyMarketPrices.representativePrice,
          sourceSystem: schema.canonicalDailyMarketPrices.sourceSystem,
          sourceLabel: schema.canonicalDailyMarketPrices.sourceLabel,
        })
        .from(schema.canonicalDailyMarketPrices)
        .innerJoin(
          schema.ampisCommodities,
          eq(schema.canonicalDailyMarketPrices.ampisCommodityId, schema.ampisCommodities.id)
        )
        .where(
          and(
            eq(schema.canonicalDailyMarketPrices.dateAd, today.dateAd),
            eq(schema.canonicalDailyMarketPrices.isCurrent, true)
          )
        ),
    ]);

    return applyAdminSecurityHeaders(
      NextResponse.json({
        success: true,
        data: {
          dateAd: today.dateAd,
          bsYear: today.bsYear,
          bsMonth: today.bsMonth,
          bsDay: today.bsDay,
          markets,
          commodities,
          prices,
        },
      })
    );
  } catch (error: unknown) {
    console.error(
      "Failed to fetch admin prices:",
      error instanceof Error ? error.message : "Unknown error"
    );
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 })
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdminSession(request);
  if (!auth.ok) {
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    );
  }

  if (!verifySameOrigin(request)) {
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 })
    );
  }

  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return applyAdminSecurityHeaders(
        NextResponse.json({ success: false, error: "Invalid request body" }, { status: 400 })
      );
    }

    const parsed = adminPriceCreateSchema.safeParse(body);
    if (!parsed.success) {
      return applyAdminSecurityHeaders(
        NextResponse.json(
          {
            success: false,
            error: parsed.error.issues[0]?.message || "Valid prices and market/commodity are required",
          },
          { status: 400 }
        )
      );
    }

    const { marketSlug, commodityCode, sourceLabel, minPrice, maxPrice, representativePrice } =
      parsed.data;

    const [market] = await db
      .select({ id: schema.markets.id })
      .from(schema.markets)
      .where(eq(schema.markets.publicSlug, marketSlug))
      .limit(1);
    const [commodity] = await db
      .select({
        id: schema.ampisCommodities.id,
        canonicalUnit: schema.ampisCommodities.canonicalUnit,
      })
      .from(schema.ampisCommodities)
      .where(eq(schema.ampisCommodities.code, commodityCode))
      .limit(1);

    if (!market || !commodity) {
      return applyAdminSecurityHeaders(
        NextResponse.json({ success: false, error: "Market or commodity not found" }, { status: 404 })
      );
    }

    const today = getNepalDate();
    const minStr = minPrice.toFixed(2);
    const maxStr = maxPrice.toFixed(2);
    const repStr = representativePrice.toFixed(2);

    const payloadJson = JSON.stringify({
      marketSlug,
      commodityCode,
      dateAd: today.dateAd,
      minPrice: minStr,
      maxPrice: maxStr,
      representativePrice: repStr,
      sourceLabel,
    });
    const checksum = createHash("sha256").update(payloadJson).digest("hex");

    const workerDb = getWorkerDb();
    const txResult = await workerDb.transaction(async (tx) => {
      const [currentPrice] = await tx
        .select({
          id: schema.canonicalDailyMarketPrices.id,
          version: schema.canonicalDailyMarketPrices.version,
          sourceSystem: schema.canonicalDailyMarketPrices.sourceSystem,
        })
        .from(schema.canonicalDailyMarketPrices)
        .where(
          and(
            eq(schema.canonicalDailyMarketPrices.marketId, market.id),
            eq(schema.canonicalDailyMarketPrices.ampisCommodityId, commodity.id),
            eq(schema.canonicalDailyMarketPrices.dateAd, today.dateAd),
            eq(schema.canonicalDailyMarketPrices.isCurrent, true)
          )
        )
        .limit(1);

      if (currentPrice?.sourceSystem === "AMPIS") {
        return { conflict: true as const, id: null };
      }

      const [batch] = await tx
        .insert(schema.rawIngestionBatches)
        .values({
          sourceAdapter: "ADMIN_PORTAL",
          fetchedAt: today.now,
          payloadChecksumSha256: checksum,
          storageKey: `admin/${marketSlug}/${commodityCode}/${today.dateAd}`,
          rawPayload: payloadJson,
          status: "SUCCESS",
          recordsExtractedCount: 1,
          recordsAcceptedCount: 1,
          recordsQuarantinedCount: 0,
        })
        .returning({ id: schema.rawIngestionBatches.id });

      const [observation] = await tx
        .insert(schema.sourceObservations)
        .values({
          batchId: batch.id,
          marketId: market.id,
          ampisCommodityId: commodity.id,
          sourceSystem: "ADMIN_BENCHMARK",
          sourceDatasetIdentifier: sourceLabel || "admin_portal_benchmark",
          observedDateAd: today.dateAd,
          observedAtTimestamp: today.now,
          observedPricePrimary: repStr,
          observedPriceMin: minStr,
          observedPriceMax: maxStr,
          priceMeasureType: "MIDPOINT",
          sourceUnit: commodity.canonicalUnit,
        })
        .returning({ id: schema.sourceObservations.id });

      if (currentPrice) {
        await tx
          .update(schema.canonicalDailyMarketPrices)
          .set({
            isCurrent: false,
            supersededAt: today.now,
            supersededReason: `Updated by ADMIN_BENCHMARK batch #${batch.id}`,
          })
          .where(eq(schema.canonicalDailyMarketPrices.id, currentPrice.id));

        const [inserted] = await tx
          .insert(schema.canonicalDailyMarketPrices)
          .values({
            marketId: market.id,
            ampisCommodityId: commodity.id,
            dateAd: today.dateAd,
            bsYear: today.bsYear,
            bsMonth: today.bsMonth,
            bsDay: today.bsDay,
            minPrice: minStr,
            maxPrice: maxStr,
            representativePrice: repStr,
            priceMeasureType: "MIDPOINT",
            canonicalUnit: commodity.canonicalUnit,
            sourceSystem: "ADMIN_BENCHMARK",
            sourceLabel,
            version: currentPrice.version + 1,
            isCurrent: true,
            sourceObservationId: observation.id,
          })
          .returning({ id: schema.canonicalDailyMarketPrices.id });

        await tx
          .update(schema.canonicalDailyMarketPrices)
          .set({ supersededById: inserted.id })
          .where(eq(schema.canonicalDailyMarketPrices.id, currentPrice.id));

        return { conflict: false as const, id: inserted.id };
      }

      const [inserted] = await tx
        .insert(schema.canonicalDailyMarketPrices)
        .values({
          marketId: market.id,
          ampisCommodityId: commodity.id,
          dateAd: today.dateAd,
          bsYear: today.bsYear,
          bsMonth: today.bsMonth,
          bsDay: today.bsDay,
          minPrice: minStr,
          maxPrice: maxStr,
          representativePrice: repStr,
          priceMeasureType: "MIDPOINT",
          canonicalUnit: commodity.canonicalUnit,
          sourceSystem: "ADMIN_BENCHMARK",
          sourceLabel,
          version: 1,
          isCurrent: true,
          sourceObservationId: observation.id,
        })
        .returning({ id: schema.canonicalDailyMarketPrices.id });

      return { conflict: false as const, id: inserted.id };
    });

    if (txResult.conflict) {
      return applyAdminSecurityHeaders(
        NextResponse.json(
          {
            success: false,
            error: "AMPIS live price already exists; reference benchmark was not applied",
          },
          { status: 409 }
        )
      );
    }

    return applyAdminSecurityHeaders(
      NextResponse.json({ success: true, id: txResult.id, dateAd: today.dateAd })
    );
  } catch (error: unknown) {
    console.error(
      "Failed to save admin benchmark:",
      error instanceof Error ? error.message : "Unknown error"
    );
    return applyAdminSecurityHeaders(
      NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 })
    );
  }
}
