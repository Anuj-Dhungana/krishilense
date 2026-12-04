import { NextResponse, NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "../../../db";
import * as schema from "../../../db/schema";
import {
  generateRecommendations,
  recommendationRequestSchema,
  type CropCalendarCandidate,
  type DistrictRecord,
  type InsufficientDataCrop,
  type MarketRecord,
  type MunicipalityRecord,
  type RecommendedCrop,
  type SeasonalBaselineRecord,
} from "../../../lib/recommendations/engine";

export type { RecommendedCrop, InsufficientDataCrop };

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "Invalid JSON request body" },
        { status: 400 }
      );
    }

    const parsed = recommendationRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: parsed.error.issues[0]?.message || "Invalid recommendation request parameters",
          fieldErrors: parsed.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const { district_slug, municipality_slug, irrigation_status, planting_month } = parsed.data;

    // 1. Get District Context
    const districtRows = await db
      .select({
        id: schema.administrativeDistricts.id,
        slug: schema.administrativeDistricts.slug,
        nameEn: schema.administrativeDistricts.nameEn,
        nameNe: schema.administrativeDistricts.nameNe,
        provinceId: schema.administrativeDistricts.provinceId,
        provinceNameEn: schema.provinces.nameEn,
        provinceNameNe: schema.provinces.nameNe,
        defaultAgroZone: schema.administrativeDistricts.defaultAgroZone,
        averageElevationMeters: schema.administrativeDistricts.averageElevationMeters,
      })
      .from(schema.administrativeDistricts)
      .innerJoin(
        schema.provinces,
        eq(schema.administrativeDistricts.provinceId, schema.provinces.id)
      )
      .where(eq(schema.administrativeDistricts.slug, district_slug))
      .limit(1);

    if (!districtRows.length) {
      return NextResponse.json({ success: false, error: "District not found" }, { status: 404 });
    }

    const currentDistrict: DistrictRecord = districtRows[0];

    let selectedMunicipality: MunicipalityRecord | null = null;
    if (municipality_slug) {
      const munRows = await db
        .select({
          id: schema.municipalities.id,
          districtId: schema.municipalities.districtId,
          slug: schema.municipalities.slug,
          nameEn: schema.municipalities.nameEn,
          nameNe: schema.municipalities.nameNe,
          elevationMeters: schema.municipalities.elevationMeters,
        })
        .from(schema.municipalities)
        .where(
          and(
            eq(schema.municipalities.slug, municipality_slug),
            eq(schema.municipalities.districtId, currentDistrict.id)
          )
        )
        .limit(1);

      if (!munRows.length) {
        return NextResponse.json(
          { success: false, error: "Municipality not found in the selected district" },
          { status: 404 }
        );
      }
      selectedMunicipality = munRows[0];
    }

    // 2. Fetch crop calendars, all markets (with full geographic hierarchy), and all seasonal baselines
    const [rawCandidates, allMarkets, allBaselines] = await Promise.all([
      db
        .select({
          calendarId: schema.cropCalendars.id,
          varietySystemId: schema.cropVarietySystems.id,
          productionSystem: schema.cropVarietySystems.productionSystem,
          agroZone: schema.cropCalendars.agroZone,
          altMin: schema.cropCalendars.altitudeMinMeters,
          altMax: schema.cropCalendars.altitudeMaxMeters,
          sowStart: schema.cropCalendars.sowBsOptimalStartMonth,
          sowEnd: schema.cropCalendars.sowBsOptimalEndMonth,
          lateGraceDays: schema.cropCalendars.sowBsLateGraceDays,
          referenceDocument: schema.cropCalendars.referenceDocument,
          varietyId: schema.cropVarieties.id,
          varietySlug: schema.cropVarieties.slug,
          varietyNameEn: schema.cropVarieties.nameEn,
          varietyNameNe: schema.cropVarieties.nameNe,
          maturityMin: schema.cropVarieties.maturityDaysMin,
          maturityMax: schema.cropVarieties.maturityDaysMax,
          cropId: schema.canonicalCrops.id,
          cropSlug: schema.canonicalCrops.slug,
          cropNameEn: schema.canonicalCrops.nameEn,
          cropNameNe: schema.canonicalCrops.nameNe,
          baseWater: schema.canonicalCrops.baseWaterRequirement,
          commodityId: schema.ampisCommodities.id,
          commodityCode: schema.ampisCommodities.code,
          canonicalUnit: schema.ampisCommodities.canonicalUnit,
          imageUrl: schema.ampisCommodities.imageUrl,
        })
        .from(schema.cropCalendars)
        .innerJoin(
          schema.cropVarietySystems,
          eq(schema.cropCalendars.varietySystemId, schema.cropVarietySystems.id)
        )
        .innerJoin(
          schema.cropVarieties,
          eq(schema.cropVarietySystems.varietyId, schema.cropVarieties.id)
        )
        .innerJoin(
          schema.canonicalCrops,
          eq(schema.cropVarieties.cropId, schema.canonicalCrops.id)
        )
        .innerJoin(
          schema.ampisCommodities,
          eq(schema.cropVarietySystems.ampisCommodityId, schema.ampisCommodities.id)
        )
        .where(eq(schema.cropCalendars.agroZone, currentDistrict.defaultAgroZone)),

      db
        .select({
          id: schema.markets.id,
          publicSlug: schema.markets.publicSlug,
          nameEn: schema.markets.nameEn,
          nameNe: schema.markets.nameNe,
          municipalityId: schema.markets.municipalityId,
          municipalitySlug: schema.municipalities.slug,
          districtId: schema.administrativeDistricts.id,
          districtSlug: schema.administrativeDistricts.slug,
          districtNameEn: schema.administrativeDistricts.nameEn,
          districtNameNe: schema.administrativeDistricts.nameNe,
          provinceId: schema.provinces.id,
          provinceNameEn: schema.provinces.nameEn,
          provinceNameNe: schema.provinces.nameNe,
          agroZone: schema.administrativeDistricts.defaultAgroZone,
          elevationMeters: schema.markets.elevationMeters,
          latitude: schema.markets.latitude,
          longitude: schema.markets.longitude,
          isFederalHub: schema.markets.isFederalHub,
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
        .innerJoin(
          schema.provinces,
          eq(schema.administrativeDistricts.provinceId, schema.provinces.id)
        ),

      db
        .select({
          marketId: schema.seasonalBaselines.marketId,
          ampisCommodityId: schema.seasonalBaselines.ampisCommodityId,
          bsMonth: schema.seasonalBaselines.bsMonth,
          baselineStartYearBs: schema.seasonalBaselines.baselineStartYearBs,
          baselineEndYearBs: schema.seasonalBaselines.baselineEndYearBs,
          baselineMonthlyMedian: schema.seasonalBaselines.baselineMonthlyMedian,
          deltaSpiPct: schema.seasonalBaselines.deltaSpiPct,
          cvDaily: schema.seasonalBaselines.cvDaily,
          cvAnnual: schema.seasonalBaselines.cvAnnual,
          validYearsCount: schema.seasonalBaselines.validYearsCount,
          totalObservationsCount: schema.seasonalBaselines.totalObservationsCount,
          historicalConfidenceScore: schema.seasonalBaselines.historicalConfidenceScore,
        })
        .from(schema.seasonalBaselines),
    ]);

    const result = generateRecommendations({
      district: currentDistrict,
      municipality: selectedMunicipality,
      irrigation: irrigation_status,
      plantingMonth: planting_month,
      candidates: rawCandidates as CropCalendarCandidate[],
      markets: allMarkets as MarketRecord[],
      baselines: allBaselines as SeasonalBaselineRecord[],
    });

    return NextResponse.json(result);
  } catch (error: unknown) {
    console.error("❌ Recommendation API error:", error);
    return NextResponse.json({ success: false, error: "Internal Server Error" }, { status: 500 });
  }
}
