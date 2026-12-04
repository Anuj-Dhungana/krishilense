import { NextResponse, NextRequest } from "next/server";
import { db } from "../../../db";
import * as schema from "../../../db/schema";
import { eq } from "drizzle-orm";

export const dynamic = "force-dynamic";

export interface RecommendedCrop {
  cropNameEn: string;
  cropNameNe: string;
  varietyNameNe: string;
  commodityCode: string;
  canonicalUnit: string;
  imageUrl?: string | null;
  maturityDaysRange: [number, number];
  expectedHarvestMonth: number;
  historicalMedianPrice: number;
  seasonalAdvantagePct: number | null;
  dailyVolatilityPct: number | null;
  annualVariabilityPct: number | null;
  confidenceScore: number;
  confidenceTierNe: string;
  isOptimalAgronomy: boolean;
  explanationNe: string;
}

export interface InsufficientDataCrop {
  cropNameNe: string;
  varietyNameNe: string;
  commodityCode: string;
  imageUrl?: string | null;
  reason: string;
}

const VALID_IRRIGATION_STATUSES = new Set(["IRRIGATED", "SEMI_IRRIGATED", "RAINFED"]);

function isMonthInWindow(month: number, start: number, end: number): boolean {
  if (start <= end) {
    return month >= start && month <= end;
  }
  // Cross-year Bikram Sambat window (e.g., Chaitra 12 to Baisakh 1)
  return month >= start || month <= end;
}

function getTimingFit(month: number, start: number, end: number): 0 | 1 | 2 {
  if (isMonthInWindow(month, start, end)) {
    return 2;
  }
  const graceMonth = (end % 12) + 1;
  return month === graceMonth ? 1 : 0;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { district_slug, irrigation_status, planting_month } = body ?? {};

    const selectedDistrictSlug = typeof district_slug === "string" && district_slug.trim()
      ? district_slug.trim()
      : "jhapa";
    const selectedIrrigation = typeof irrigation_status === "string" && irrigation_status.trim()
      ? irrigation_status.trim()
      : "IRRIGATED";
    if (!VALID_IRRIGATION_STATUSES.has(selectedIrrigation)) {
      return NextResponse.json({ success: false, error: "Invalid irrigation_status" }, { status: 400 });
    }

    const parsedMonth = planting_month === undefined || planting_month === null || planting_month === ""
      ? 6
      : Number(planting_month);
    if (!Number.isInteger(parsedMonth) || parsedMonth < 1 || parsedMonth > 12) {
      return NextResponse.json({ success: false, error: "planting_month must be between 1 and 12" }, { status: 400 });
    }
    const selectedMonth = parsedMonth;

    // 1. Get District Context
    const district = await db
      .select()
      .from(schema.administrativeDistricts)
      .where(eq(schema.administrativeDistricts.slug, selectedDistrictSlug))
      .limit(1);

    if (!district.length) {
      return NextResponse.json({ success: false, error: "District not found" }, { status: 404 });
    }

    const currentDistrict = district[0];
    const agroZone = currentDistrict.defaultAgroZone;
    const elevation = currentDistrict.averageElevationMeters;

    // 2. Query All Crop Calendars matching this Agro-Zone
    const rawCandidates = await db
      .select({
        calendarId: schema.cropCalendars.id,
        agroZone: schema.cropCalendars.agroZone,
        altMin: schema.cropCalendars.altitudeMinMeters,
        altMax: schema.cropCalendars.altitudeMaxMeters,
        sowStart: schema.cropCalendars.sowBsOptimalStartMonth,
        sowEnd: schema.cropCalendars.sowBsOptimalEndMonth,
        lateGraceDays: schema.cropCalendars.sowBsLateGraceDays,
        varietySlug: schema.cropVarieties.slug,
        varietyNameEn: schema.cropVarieties.nameEn,
        varietyNameNe: schema.cropVarieties.nameNe,
        maturityMin: schema.cropVarieties.maturityDaysMin,
        maturityMax: schema.cropVarieties.maturityDaysMax,
        cropSlug: schema.canonicalCrops.slug,
        cropNameEn: schema.canonicalCrops.nameEn,
        cropNameNe: schema.canonicalCrops.nameNe,
        baseWater: schema.canonicalCrops.baseWaterRequirement,
        commodityCode: schema.ampisCommodities.code,
        commodityId: schema.ampisCommodities.id,
        canonicalUnit: schema.ampisCommodities.canonicalUnit,
        imageUrl: schema.ampisCommodities.imageUrl,
      })
      .from(schema.cropCalendars)
      .innerJoin(schema.cropVarietySystems, eq(schema.cropCalendars.varietySystemId, schema.cropVarietySystems.id))
      .innerJoin(schema.cropVarieties, eq(schema.cropVarietySystems.varietyId, schema.cropVarieties.id))
      .innerJoin(schema.canonicalCrops, eq(schema.cropVarieties.cropId, schema.canonicalCrops.id))
      .innerJoin(schema.ampisCommodities, eq(schema.cropVarietySystems.ampisCommodityId, schema.ampisCommodities.id))
      .where(eq(schema.cropCalendars.agroZone, agroZone));

    // Benchmark Market (Kalimati)
    const market = await db
      .select()
      .from(schema.markets)
      .where(eq(schema.markets.publicSlug, "kalimati"))
      .limit(1);

    if (!market.length) {
      return NextResponse.json({ success: false, error: "Market not found" }, { status: 404 });
    }

    const marketId = market[0].id;
    const altitudeBuffer = 150;

    // Fetch ALL baselines for Kalimati in ONE query (avoids N+1 loop queries)
    const allBaselines = await db
      .select()
      .from(schema.seasonalBaselines)
      .where(eq(schema.seasonalBaselines.marketId, marketId));

    // Map: key = `${commodityId}-${bsMonth}`
    const baselineMap = new Map(
      allBaselines.map((b) => [`${b.ampisCommodityId}-${b.bsMonth}`, b])
    );

    const cohortA: RecommendedCrop[] = [];
    const cohortB: RecommendedCrop[] = [];
    const cohortC: RecommendedCrop[] = [];
    const cohortD: InsufficientDataCrop[] = [];
    const diagnostics: string[] = [];

    // Evaluate all calendar entries and keep the best agronomic match per variety
    const bestByVariety = new Map<string, {
      crop: (typeof rawCandidates)[number];
      fitZone: 0 | 1 | 2;
      fitWater: 0 | 1 | 2;
      fitTiming: 0 | 1 | 2;
      score: number;
    }>();

    for (const crop of rawCandidates) {
      let fitZone: 0 | 1 | 2 = 0;
      if (elevation >= crop.altMin && elevation <= crop.altMax) {
        fitZone = 2;
      } else if (
        elevation >= crop.altMin - altitudeBuffer &&
        elevation <= crop.altMax + altitudeBuffer
      ) {
        fitZone = 1;
      }

      let fitWater: 0 | 1 | 2 = 2;
      if (crop.baseWater === "HIGH_IRRIGATED" && selectedIrrigation === "RAINFED") {
        fitWater = 0;
      } else if (crop.baseWater === "HIGH_IRRIGATED" && selectedIrrigation === "SEMI_IRRIGATED") {
        fitWater = 1;
      }

      const fitTiming = getTimingFit(selectedMonth, crop.sowStart, crop.sowEnd);
      const isViable = fitZone > 0 && fitWater > 0 && fitTiming > 0;
      const score = isViable ? fitZone + fitWater + fitTiming : -1;

      const existing = bestByVariety.get(crop.varietySlug);
      if (!existing || score > existing.score) {
        bestByVariety.set(crop.varietySlug, { crop, fitZone, fitWater, fitTiming, score });
      }
    }

    for (const { crop, fitZone, fitWater, fitTiming } of bestByVariety.values()) {
      // -------------------------------------------------------------
      // GATE 1: 3-Tier Agronomic Viability
      // -------------------------------------------------------------
      if (fitZone === 0 || fitWater === 0 || fitTiming === 0) {
        if (fitTiming === 0) {
          diagnostics.push(`${crop.cropNameNe} (${crop.varietyNameNe}) सिजन बाहिर पर्छ।`);
        }
        continue;
      }

      const isOptimalAgronomy = fitZone === 2 && fitWater === 2 && fitTiming === 2;

      // -------------------------------------------------------------
      // EXPECTED HARVEST WINDOW CALCULATION
      // -------------------------------------------------------------
      const avgMaturityDays = (crop.maturityMin + crop.maturityMax) / 2;
      const maturityMonthsOffset = Math.round(avgMaturityDays / 30);
      const harvestMonth = ((selectedMonth + maturityMonthsOffset - 1) % 12) + 1;

      // -------------------------------------------------------------
      // GATE 2: Historical Market Evidence Lookup (Instant Memory Map!)
      // -------------------------------------------------------------
      const b = baselineMap.get(`${crop.commodityId}-${harvestMonth}`);

      if (!b) {
        cohortD.push({
          cropNameNe: crop.cropNameNe,
          varietyNameNe: crop.varietyNameNe,
          commodityCode: crop.commodityCode,
          imageUrl: crop.imageUrl || null,
          reason: "कृषि रूपमा उपयुक्त तर यस बजारमा ऐतिहासिक मूल्य तथ्याङ्क उपलब्ध छैन।",
        });
        continue;
      }

      const deltaSpi = b.deltaSpiPct ? parseFloat(b.deltaSpiPct) : null;
      const hcs = parseFloat(b.historicalConfidenceScore);
      const isHighConfidence = hcs >= 75.0 && b.validYearsCount >= 4;

      const candidateCard: RecommendedCrop = {
        cropNameEn: crop.cropNameEn,
        cropNameNe: crop.cropNameNe,
        varietyNameNe: crop.varietyNameNe,
        commodityCode: crop.commodityCode,
        canonicalUnit: crop.canonicalUnit,
        imageUrl: crop.imageUrl || null,
        maturityDaysRange: [crop.maturityMin, crop.maturityMax],
        expectedHarvestMonth: harvestMonth,
        historicalMedianPrice: parseFloat(b.baselineMonthlyMedian),
        seasonalAdvantagePct: deltaSpi,
        dailyVolatilityPct: b.cvDaily ? parseFloat(b.cvDaily) : null,
        annualVariabilityPct: b.cvAnnual ? parseFloat(b.cvAnnual) : null,
        confidenceScore: hcs,
        confidenceTierNe: isHighConfidence ? "उच्च ऐतिहासिक तथ्याङ्क" : "मध्यम ऐतिहासिक तथ्याङ्क",
        isOptimalAgronomy,
        explanationNe: `तपाईंको क्षेत्रको लागि यो बाली उपयुक्त छ। यस समयमा लगाउँदा करिब ${crop.maturityMin}–${crop.maturityMax} दिनपछि बजारमा पुग्छ जहाँ ऐतिहासिक रूपमा राम्रो मौसमी मूल्य प्राप्त हुने गरेको देखिन्छ।`,
      };

      // -------------------------------------------------------------
      // COHORT CLASSIFICATION
      // -------------------------------------------------------------
      if (isOptimalAgronomy) {
        if (isHighConfidence) {
          cohortA.push(candidateCard);
        } else {
          cohortB.push(candidateCard);
        }
      } else {
        cohortC.push(candidateCard);
      }
    }

    cohortA.sort((a, b) => (b.seasonalAdvantagePct ?? -99) - (a.seasonalAdvantagePct ?? -99));
    cohortB.sort((a, b) => (b.seasonalAdvantagePct ?? -99) - (a.seasonalAdvantagePct ?? -99));
    cohortC.sort((a, b) => (b.seasonalAdvantagePct ?? -99) - (a.seasonalAdvantagePct ?? -99));

    return NextResponse.json({
      success: true,
      context: {
        district: currentDistrict.nameNe,
        agroZone: currentDistrict.defaultAgroZone,
        elevationMeters: currentDistrict.averageElevationMeters,
        irrigationStatus: selectedIrrigation,
        plantingMonth: selectedMonth,
      },
      cohort_a: cohortA,
      cohort_b: cohortB,
      cohort_c: cohortC,
      cohort_d: cohortD,
      diagnostics,
      hasRecommendations: cohortA.length > 0 || cohortB.length > 0 || cohortC.length > 0,
    });
  } catch (error: unknown) {
    console.error("❌ Recommendation API error:", error);
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}