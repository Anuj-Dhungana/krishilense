import { z } from "zod";

export const IRRIGATION_STATUSES = ["IRRIGATED", "SEMI_IRRIGATED", "RAINFED"] as const;
export type IrrigationStatus = (typeof IRRIGATION_STATUSES)[number];
export type AgroZone = "TERAI" | "MID_HILLS" | "HIGH_HILLS";
export type WaterRequirement = "LOW_RAINFED" | "MODERATE" | "HIGH_IRRIGATED";
export type ProductionSystem = "OPEN_FIELD" | "PLASTIC_TUNNEL" | "GREENHOUSE" | "POND";

export const MIN_SUFFICIENT_YEARS = 3;
export const MIN_SUFFICIENT_CONFIDENCE = 50;
export const HIGH_CONFIDENCE_THRESHOLD = 75;
export const HIGH_CONFIDENCE_MIN_YEARS = 4;

export const recommendationRequestSchema = z.object({
  district_slug: z
    .string({ error: "district_slug is required and must be a string" })
    .trim()
    .min(1, "district_slug cannot be empty"),
  municipality_slug: z
    .string({ error: "municipality_slug must be a string" })
    .trim()
    .min(1, "municipality_slug cannot be empty")
    .optional(),
  irrigation_status: z.enum(IRRIGATION_STATUSES, {
    error: "irrigation_status must be one of IRRIGATED, SEMI_IRRIGATED, or RAINFED",
  }),
  planting_month: z.preprocess(
    (val) => {
      if (typeof val === "number") return val;
      if (typeof val === "string") {
        const trimmed = val.trim();
        if (!trimmed || !/^\d+$/u.test(trimmed)) return NaN;
        return Number(trimmed);
      }
      return NaN;
    },
    z
      .number({ error: "planting_month must be an integer between 1 and 12" })
      .int("planting_month must be an integer between 1 and 12")
      .min(1, "planting_month must be between 1 and 12")
      .max(12, "planting_month must be between 1 and 12")
  ),
});

export type RecommendationRequestInput = z.infer<typeof recommendationRequestSchema>;

export interface DistrictRecord {
  id: number;
  slug: string;
  nameEn: string;
  nameNe: string;
  provinceId: number;
  provinceNameEn?: string;
  provinceNameNe?: string;
  defaultAgroZone: AgroZone;
  averageElevationMeters: number;
}

export interface MunicipalityRecord {
  id: number;
  districtId: number;
  slug: string;
  nameEn: string;
  nameNe: string;
  elevationMeters: number;
}

export interface MarketRecord {
  id: number;
  publicSlug: string;
  nameEn: string;
  nameNe: string;
  municipalityId: number;
  municipalitySlug: string;
  districtId: number;
  districtSlug: string;
  districtNameEn: string;
  districtNameNe: string;
  provinceId: number;
  provinceNameEn: string;
  provinceNameNe: string;
  agroZone: AgroZone;
  elevationMeters: number;
  latitude: string;
  longitude: string;
  isFederalHub: boolean;
}

export interface CropCalendarCandidate {
  calendarId: number;
  varietySystemId: number;
  productionSystem: ProductionSystem;
  agroZone: AgroZone;
  altMin: number;
  altMax: number;
  sowStart: number;
  sowEnd: number;
  lateGraceDays: number;
  referenceDocument: string;
  varietyId: number;
  varietySlug: string;
  varietyNameEn: string;
  varietyNameNe: string;
  maturityMin: number;
  maturityMax: number;
  cropId: number;
  cropSlug: string;
  cropNameEn: string;
  cropNameNe: string;
  baseWater: WaterRequirement;
  commodityId: number;
  commodityCode: string;
  canonicalUnit: string;
  imageUrl: string | null;
}

export interface SeasonalBaselineRecord {
  marketId: number;
  ampisCommodityId: number;
  bsMonth: number;
  baselineStartYearBs: number;
  baselineEndYearBs: number;
  baselineMonthlyMedian: string;
  deltaSpiPct: string | null;
  cvDaily: string | null;
  cvAnnual: string | null;
  validYearsCount: number;
  totalObservationsCount: number;
  historicalConfidenceScore: string;
}

export type MarketScope =
  | "LOCAL_MUNICIPALITY"
  | "LOCAL_DISTRICT"
  | "SAME_PROVINCE"
  | "SAME_AGRO_ZONE"
  | "NATIONAL_FALLBACK"
  | "REGIONAL_FALLBACK";

export interface SelectedMarketSummary {
  slug: string;
  nameEn: string;
  nameNe: string;
  districtNameEn: string;
  districtNameNe: string;
  provinceNameEn: string;
  provinceNameNe: string;
  distanceKm: number | null;
  isLocalMarket: boolean;
  isFallbackMarket: boolean;
  marketScope: MarketScope;
  historicalDataPeriod: { startYearBs: number; endYearBs: number } | null;
  validYearsCount: number | null;
  confidenceScore: number | null;
  confidenceWarningNe: string | null;
  confidenceWarningEn: string | null;
}

export interface AgronomicSuitabilityInfo {
  isOptimal: boolean;
  zoneFit: 0 | 1 | 2;
  waterFit: 0 | 1 | 2;
  timingFit: 0 | 1 | 2;
  productionSystem: ProductionSystem;
  altitudeRangeMeters: [number, number];
  sowingWindowBs: [number, number];
  referenceDocument: string;
  labelNe: string;
  labelEn: string;
}

export interface CropMarketEvidence {
  marketEvidenceAvailable: boolean;
  marketSlug: string;
  marketNameEn: string;
  marketNameNe: string;
  distanceKm: number | null;
  isLocalMarket: boolean;
  isFallbackMarket: boolean;
  marketScope: MarketScope;
  historicalDataPeriod: { startYearBs: number; endYearBs: number };
  validYearsCount: number;
  totalObservationsCount: number;
  confidenceScore: number;
  isHighConfidence: boolean;
  confidenceTierNe: string;
  confidenceTierEn: string;
  confidenceWarningNe: string | null;
  confidenceWarningEn: string | null;
  notAPredictionNoticeNe: string;
  notAPredictionNoticeEn: string;
}

export interface RecommendedCrop {
  cropNameEn: string;
  cropNameNe: string;
  varietyNameEn: string;
  varietyNameNe: string;
  commodityCode: string;
  canonicalUnit: string;
  imageUrl?: string | null;
  productionSystem: ProductionSystem;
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
  explanationEn: string;
  agronomicSuitability: AgronomicSuitabilityInfo;
  marketEvidence: CropMarketEvidence;
}

export interface InsufficientDataCrop {
  cropNameEn: string;
  cropNameNe: string;
  varietyNameEn: string;
  varietyNameNe: string;
  commodityCode: string;
  imageUrl?: string | null;
  productionSystem: ProductionSystem;
  maturityDaysRange: [number, number];
  expectedHarvestMonth: number;
  agronomicSuitability: AgronomicSuitabilityInfo;
  marketEvidenceAvailable: false;
  reason: string;
  reasonEn: string;
}

export interface RecommendationEngineResult {
  success: true;
  context: {
    district: string;
    districtEn: string;
    districtSlug: string;
    municipality: string | null;
    municipalityEn: string | null;
    agroZone: AgroZone;
    elevationMeters: number;
    irrigationStatus: IrrigationStatus;
    plantingMonth: number;
    selectedMarket: SelectedMarketSummary | null;
    marketEvidenceAvailable: boolean;
    notAPredictionNoticeNe: string;
    notAPredictionNoticeEn: string;
  };
  cohort_a: RecommendedCrop[];
  cohort_b: RecommendedCrop[];
  cohort_c: RecommendedCrop[];
  cohort_d: InsufficientDataCrop[];
  diagnostics: string[];
  hasRecommendations: boolean;
  hasAgronomicMatches: boolean;
}

const BS_MONTH_NAMES_NE = [
  "बैशाख", "जेठ", "असार", "साउन", "भदौ", "असोज",
  "कार्तिक", "मंसिर", "पुस", "माघ", "फागुन", "चैत",
];

const BS_MONTH_NAMES_EN = [
  "Baisakh", "Jestha", "Ashad", "Shrawan", "Bhadra", "Ashwin",
  "Kartik", "Mangsir", "Poush", "Magh", "Falgun", "Chaitra",
];

const PRODUCTION_SYSTEM_LABELS: Record<ProductionSystem, { ne: string; en: string }> = {
  OPEN_FIELD: { ne: "खुल्ला खेत", en: "Open Field" },
  PLASTIC_TUNNEL: { ne: "प्लास्टिक टनेल", en: "Plastic Tunnel" },
  GREENHOUSE: { ne: "हरितगृह", en: "Greenhouse" },
  POND: { ne: "पोखरी", en: "Pond" },
};

const NOT_A_PREDICTION_NE =
  "ऐतिहासिक थोक मूल्य विगतका वर्षहरूको अवलोकन मात्र हो; यसले भविष्यको बजार मूल्यको ग्यारेन्टी गर्दैन।";
const NOT_A_PREDICTION_EN =
  "Historical wholesale prices reflect past observations only and are not a forecast or guarantee of future market prices.";

export function isMonthInWindow(month: number, start: number, end: number): boolean {
  if (start <= end) {
    return month >= start && month <= end;
  }
  return month >= start || month <= end;
}

export function getTimingFit(month: number, start: number, end: number): 0 | 1 | 2 {
  if (isMonthInWindow(month, start, end)) {
    return 2;
  }
  const graceMonth = (end % 12) + 1;
  return month === graceMonth ? 1 : 0;
}

function parseNepalCoords(latStr: string, lonStr: string): { lat: number; lon: number } | null {
  const lat = Number(latStr);
  const lon = Number(lonStr);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < 25.5 ||
    lat > 31.0 ||
    lon < 79.5 ||
    lon > 89.0
  ) {
    return null;
  }
  return { lat, lon };
}

export function haversineKm(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number }
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLon * sinLon;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function isSufficientBaseline(b: SeasonalBaselineRecord): boolean {
  const hcs = Number(b.historicalConfidenceScore);
  const median = Number(b.baselineMonthlyMedian);
  return (
    b.validYearsCount >= MIN_SUFFICIENT_YEARS &&
    Number.isFinite(hcs) &&
    hcs >= MIN_SUFFICIENT_CONFIDENCE &&
    Number.isFinite(median) &&
    median > 0
  );
}

interface RankedMarketCandidate {
  market: MarketRecord;
  tier: number;
  scope: MarketScope;
  distanceKm: number | null;
  isLocalMarket: boolean;
  isFallbackMarket: boolean;
}

function computeAnchorCoords(
  district: DistrictRecord,
  municipality: MunicipalityRecord | null,
  markets: MarketRecord[]
): { lat: number; lon: number } | null {
  if (municipality) {
    const munMarkets = markets.filter((m) => m.municipalityId === municipality.id);
    for (const m of munMarkets) {
      const coords = parseNepalCoords(m.latitude, m.longitude);
      if (coords) return coords;
    }
  }

  const districtCoords = markets
    .filter((m) => m.districtId === district.id)
    .map((m) => parseNepalCoords(m.latitude, m.longitude))
    .filter((c): c is { lat: number; lon: number } => c !== null);

  if (districtCoords.length === 0) {
    return null;
  }

  const sum = districtCoords.reduce(
    (acc, c) => ({ lat: acc.lat + c.lat, lon: acc.lon + c.lon }),
    { lat: 0, lon: 0 }
  );
  return {
    lat: sum.lat / districtCoords.length,
    lon: sum.lon / districtCoords.length,
  };
}

function rankMarkets(
  district: DistrictRecord,
  municipality: MunicipalityRecord | null,
  markets: MarketRecord[]
): RankedMarketCandidate[] {
  const anchor = computeAnchorCoords(district, municipality, markets);

  return markets.map((market) => {
    let tier = 5;
    let scope: MarketScope = "REGIONAL_FALLBACK";

    if (municipality && market.municipalityId === municipality.id) {
      tier = 0;
      scope = "LOCAL_MUNICIPALITY";
    } else if (market.districtId === district.id) {
      tier = 1;
      scope = "LOCAL_DISTRICT";
    } else if (market.provinceId === district.provinceId) {
      tier = 2;
      scope = "SAME_PROVINCE";
    } else if (market.agroZone === district.defaultAgroZone) {
      tier = 3;
      scope = "SAME_AGRO_ZONE";
    } else if (market.isFederalHub) {
      tier = 4;
      scope = "NATIONAL_FALLBACK";
    }

    const marketCoords = parseNepalCoords(market.latitude, market.longitude);
    const distanceKm =
      anchor && marketCoords
        ? Number(haversineKm(anchor, marketCoords).toFixed(1))
        : null;

    const isLocalMarket = tier <= 1;
    const isFallbackMarket = !isLocalMarket;

    return {
      market,
      tier,
      scope,
      distanceKm,
      isLocalMarket,
      isFallbackMarket,
    };
  });
}

function buildFallbackWarnings(
  district: DistrictRecord,
  rankedMarket: RankedMarketCandidate,
  confidenceScore: number,
  validYearsCount: number,
  localMarketsInDistrict: MarketRecord[]
): { warningNe: string | null; warningEn: string | null } {
  const warningsNe: string[] = [];
  const warningsEn: string[] = [];

  if (rankedMarket.isFallbackMarket) {
    const distanceSuffixEn =
      rankedMarket.distanceKm !== null ? ` (${rankedMarket.distanceKm} km away)` : "";
    const distanceSuffixNe =
      rankedMarket.distanceKm !== null ? ` (करिब ${rankedMarket.distanceKm} कि.मि. टाढा)` : "";

    if (localMarketsInDistrict.length > 0) {
      const localNamesNe = localMarketsInDistrict.map((m) => m.nameNe).join(", ");
      const localNamesEn = localMarketsInDistrict.map((m) => m.nameEn).join(", ");
      warningsNe.push(
        `${district.nameNe} को स्थानीय बजार (${localNamesNe}) मा पर्याप्त ऐतिहासिक तथ्याङ्क उपलब्ध नभएकोले सन्दर्भका लागि ${rankedMarket.market.nameNe}${distanceSuffixNe} को थोक तथ्याङ्क प्रयोग गरिएको छ; यो स्थानीय बजार मूल्य होइन।`
      );
      warningsEn.push(
        `Local market (${localNamesEn}) in ${district.nameEn} lacks sufficient historical data. Showing wholesale reference data from ${rankedMarket.market.nameEn}${distanceSuffixEn}; these are not local ${district.nameEn} prices.`
      );
    } else {
      warningsNe.push(
        `${district.nameNe} जिल्लामा स्थानीय थोक बजारको ऐतिहासिक तथ्याङ्क नभएकोले सन्दर्भका लागि ${rankedMarket.market.nameNe}${distanceSuffixNe} को थोक तथ्याङ्क प्रयोग गरिएको छ; यो स्थानीय बजार मूल्य होइन।`
      );
      warningsEn.push(
        `No local wholesale market historical baseline exists for ${district.nameEn}. Showing wholesale reference data from ${rankedMarket.market.nameEn}${distanceSuffixEn}; these are not local ${district.nameEn} prices.`
      );
    }
  }

  if (confidenceScore < HIGH_CONFIDENCE_THRESHOLD || validYearsCount < HIGH_CONFIDENCE_MIN_YEARS) {
    warningsNe.push(
      `मध्यम ऐतिहासिक विश्वसनीयता (${validYearsCount} वर्षको तथ्याङ्क, स्कोर ${confidenceScore.toFixed(1)}/100)।`
    );
    warningsEn.push(
      `Moderate historical confidence (${validYearsCount} valid years, score ${confidenceScore.toFixed(1)}/100).`
    );
  }

  return {
    warningNe: warningsNe.length > 0 ? warningsNe.join(" ") : null,
    warningEn: warningsEn.length > 0 ? warningsEn.join(" ") : null,
  };
}

interface EvaluatedCalendar {
  candidate: CropCalendarCandidate;
  fitZone: 0 | 1 | 2;
  fitWater: 0 | 1 | 2;
  fitTiming: 0 | 1 | 2;
  isViable: boolean;
  isOptimal: boolean;
  score: number;
  altitudeDistance: number;
  altitudeSpan: number;
}

function evaluateCalendar(
  candidate: CropCalendarCandidate,
  elevation: number,
  irrigation: IrrigationStatus,
  plantingMonth: number
): EvaluatedCalendar {
  const altitudeBuffer = 150;
  let fitZone: 0 | 1 | 2 = 0;
  if (elevation >= candidate.altMin && elevation <= candidate.altMax) {
    fitZone = 2;
  } else if (
    elevation >= candidate.altMin - altitudeBuffer &&
    elevation <= candidate.altMax + altitudeBuffer
  ) {
    fitZone = 1;
  }

  let fitWater: 0 | 1 | 2 = 2;
  if (candidate.baseWater === "HIGH_IRRIGATED" && irrigation === "RAINFED") {
    fitWater = 0;
  } else if (candidate.baseWater === "HIGH_IRRIGATED" && irrigation === "SEMI_IRRIGATED") {
    fitWater = 1;
  }

  const fitTiming = getTimingFit(plantingMonth, candidate.sowStart, candidate.sowEnd);
  const isViable = fitZone > 0 && fitWater > 0 && fitTiming > 0;
  const isOptimal = fitZone === 2 && fitWater === 2 && fitTiming === 2;
  const score = (isViable ? 1000 : 0) + (fitZone + fitWater + fitTiming) * 10 + (isOptimal ? 5 : 0);
  const midAlt = (candidate.altMin + candidate.altMax) / 2;
  const altitudeDistance = Math.abs(elevation - midAlt);
  const altitudeSpan = candidate.altMax - candidate.altMin;

  return {
    candidate,
    fitZone,
    fitWater,
    fitTiming,
    isViable,
    isOptimal,
    score,
    altitudeDistance,
    altitudeSpan,
  };
}

function isBetterEvaluatedCalendar(next: EvaluatedCalendar, current: EvaluatedCalendar): boolean {
  if (next.score !== current.score) return next.score > current.score;
  if (next.altitudeDistance !== current.altitudeDistance) {
    return next.altitudeDistance < current.altitudeDistance;
  }
  return next.altitudeSpan < current.altitudeSpan;
}

export function generateRecommendations(params: {
  district: DistrictRecord;
  municipality?: MunicipalityRecord | null;
  irrigation: IrrigationStatus;
  plantingMonth: number;
  candidates: CropCalendarCandidate[];
  markets: MarketRecord[];
  baselines: SeasonalBaselineRecord[];
}): RecommendationEngineResult {
  const {
    district,
    municipality = null,
    irrigation,
    plantingMonth,
    candidates,
    markets,
    baselines,
  } = params;

  const elevation = municipality ? municipality.elevationMeters : district.averageElevationMeters;
  const localMarketsInDistrict = markets.filter((m) => m.districtId === district.id);
  const rankedMarkets = rankMarkets(district, municipality, markets);

  // Deduplicate baselines by (marketId, commodityId, bsMonth), preferring highest years/confidence
  const baselineByKey = new Map<string, SeasonalBaselineRecord>();
  for (const b of baselines) {
    const key = `${b.marketId}-${b.ampisCommodityId}-${b.bsMonth}`;
    const existing = baselineByKey.get(key);
    if (!existing) {
      baselineByKey.set(key, b);
      continue;
    }
    const existingScore = Number(existing.historicalConfidenceScore);
    const nextScore = Number(b.historicalConfidenceScore);
    if (
      b.validYearsCount > existing.validYearsCount ||
      (b.validYearsCount === existing.validYearsCount && nextScore > existingScore)
    ) {
      baselineByKey.set(key, b);
    }
  }

  // Aggregate per-market sufficient coverage so we can pick the primary context market
  const marketCoverage = new Map<
    number,
    {
      sufficientCount: number;
      totalScore: number;
      maxYears: number;
      minStartYear: number;
      maxEndYear: number;
    }
  >();

  for (const b of baselineByKey.values()) {
    if (!isSufficientBaseline(b)) continue;
    const hcs = Number(b.historicalConfidenceScore);
    const current = marketCoverage.get(b.marketId) ?? {
      sufficientCount: 0,
      totalScore: 0,
      maxYears: 0,
      minStartYear: b.baselineStartYearBs,
      maxEndYear: b.baselineEndYearBs,
    };
    current.sufficientCount += 1;
    current.totalScore += hcs;
    current.maxYears = Math.max(current.maxYears, b.validYearsCount);
    current.minStartYear = Math.min(current.minStartYear, b.baselineStartYearBs);
    current.maxEndYear = Math.max(current.maxEndYear, b.baselineEndYearBs);
    marketCoverage.set(b.marketId, current);
  }

  // Pick primary context market among markets that actually have sufficient historical baselines
  const sufficientRankedMarkets = rankedMarkets
    .filter((rm) => (marketCoverage.get(rm.market.id)?.sufficientCount ?? 0) > 0)
    .sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      const covA = marketCoverage.get(a.market.id)!;
      const covB = marketCoverage.get(b.market.id)!;
      const avgScoreA = covA.totalScore / covA.sufficientCount;
      const avgScoreB = covB.totalScore / covB.sufficientCount;
      const highA = avgScoreA >= HIGH_CONFIDENCE_THRESHOLD && covA.maxYears >= HIGH_CONFIDENCE_MIN_YEARS;
      const highB = avgScoreB >= HIGH_CONFIDENCE_THRESHOLD && covB.maxYears >= HIGH_CONFIDENCE_MIN_YEARS;
      if (highA !== highB) return highA ? -1 : 1;
      if (a.distanceKm !== null && b.distanceKm !== null && a.distanceKm !== b.distanceKm) {
        return a.distanceKm - b.distanceKm;
      }
      if (avgScoreB !== avgScoreA) return avgScoreB - avgScoreA;
      return covB.maxYears - covA.maxYears;
    });

  const primaryMarketCandidate = sufficientRankedMarkets[0] ?? null;
  let selectedMarketSummary: SelectedMarketSummary | null = null;
  if (primaryMarketCandidate) {
    const cov = marketCoverage.get(primaryMarketCandidate.market.id)!;
    const avgScore = Number((cov.totalScore / cov.sufficientCount).toFixed(2));
    const warnings = buildFallbackWarnings(
      district,
      primaryMarketCandidate,
      avgScore,
      cov.maxYears,
      localMarketsInDistrict
    );

    selectedMarketSummary = {
      slug: primaryMarketCandidate.market.publicSlug,
      nameEn: primaryMarketCandidate.market.nameEn,
      nameNe: primaryMarketCandidate.market.nameNe,
      districtNameEn: primaryMarketCandidate.market.districtNameEn,
      districtNameNe: primaryMarketCandidate.market.districtNameNe,
      provinceNameEn: primaryMarketCandidate.market.provinceNameEn,
      provinceNameNe: primaryMarketCandidate.market.provinceNameNe,
      distanceKm: primaryMarketCandidate.distanceKm,
      isLocalMarket: primaryMarketCandidate.isLocalMarket,
      isFallbackMarket: primaryMarketCandidate.isFallbackMarket,
      marketScope: primaryMarketCandidate.scope,
      historicalDataPeriod: {
        startYearBs: cov.minStartYear,
        endYearBs: cov.maxEndYear,
      },
      validYearsCount: cov.maxYears,
      confidenceScore: avgScore,
      confidenceWarningNe: warnings.warningNe,
      confidenceWarningEn: warnings.warningEn,
    };
  }

  // Evaluate ALL calendars matching agro-zone BEFORE deduplication
  const zoneCandidates = candidates.filter((c) => c.agroZone === district.defaultAgroZone);
  const bestByCultivationSystem = new Map<string, EvaluatedCalendar>();
  const varietyHasViableSystem = new Set<number>();
  const rejectedByVariety = new Map<number, EvaluatedCalendar>();

  for (const candidate of zoneCandidates) {
    const evaluated = evaluateCalendar(candidate, elevation, irrigation, plantingMonth);
    const cultivationKey = `${candidate.varietyId}:${candidate.productionSystem}:${candidate.commodityId}`;

    const existingForKey = bestByCultivationSystem.get(cultivationKey);
    if (!existingForKey || isBetterEvaluatedCalendar(evaluated, existingForKey)) {
      bestByCultivationSystem.set(cultivationKey, evaluated);
    }

    if (evaluated.isViable) {
      varietyHasViableSystem.add(candidate.varietyId);
    } else {
      const existingRejected = rejectedByVariety.get(candidate.varietyId);
      if (!existingRejected || isBetterEvaluatedCalendar(evaluated, existingRejected)) {
        rejectedByVariety.set(candidate.varietyId, evaluated);
      }
    }
  }

  const cohortA: RecommendedCrop[] = [];
  const cohortB: RecommendedCrop[] = [];
  const cohortC: RecommendedCrop[] = [];
  const cohortD: InsufficientDataCrop[] = [];
  const diagnostics: string[] = [];

  for (const [varietyId, rejected] of rejectedByVariety.entries()) {
    if (!varietyHasViableSystem.has(varietyId)) {
      if (rejected.fitTiming === 0) {
        diagnostics.push(
          `${rejected.candidate.cropNameNe} (${rejected.candidate.varietyNameNe}) सिजन बाहिर पर्छ।`
        );
      } else if (rejected.fitWater === 0) {
        diagnostics.push(
          `${rejected.candidate.cropNameNe} (${rejected.candidate.varietyNameNe}) का लागि पर्याप्त सिँचाइ आवश्यक पर्छ।`
        );
      } else {
        diagnostics.push(
          `${rejected.candidate.cropNameNe} (${rejected.candidate.varietyNameNe}) उचाइ सीमा बाहिर पर्छ।`
        );
      }
    }
  }

  for (const evaluated of bestByCultivationSystem.values()) {
    if (!evaluated.isViable) continue;

    const { candidate, fitZone, fitWater, fitTiming, isOptimal } = evaluated;
    const avgMaturityDays = (candidate.maturityMin + candidate.maturityMax) / 2;
    const maturityMonthsOffset = Math.round(avgMaturityDays / 30);
    const harvestMonth = ((plantingMonth + maturityMonthsOffset - 1) % 12) + 1;

    const sysLabels = PRODUCTION_SYSTEM_LABELS[candidate.productionSystem];
    const agronomicSuitability: AgronomicSuitabilityInfo = {
      isOptimal,
      zoneFit: fitZone,
      waterFit: fitWater,
      timingFit: fitTiming,
      productionSystem: candidate.productionSystem,
      altitudeRangeMeters: [candidate.altMin, candidate.altMax],
      sowingWindowBs: [candidate.sowStart, candidate.sowEnd],
      referenceDocument: candidate.referenceDocument,
      labelNe: isOptimal
        ? `उत्कृष्ट कृषि अनुकूलता (${sysLabels.ne})`
        : `सर्तसहित कृषि अनुकूलता (${sysLabels.ne})`,
      labelEn: isOptimal
        ? `Optimal Agronomy (${sysLabels.en})`
        : `Conditional Agronomy (${sysLabels.en})`,
    };

    // Select the best SUFFICIENT market evidence for (commodityId, harvestMonth)
    const sufficientMarketMatches: Array<{
      rankedMarket: RankedMarketCandidate;
      baseline: SeasonalBaselineRecord;
      hcs: number;
      isHighConfidence: boolean;
    }> = [];

    for (const rankedMarket of rankedMarkets) {
      const b = baselineByKey.get(
        `${rankedMarket.market.id}-${candidate.commodityId}-${harvestMonth}`
      );
      if (!b || !isSufficientBaseline(b)) continue;
      const hcs = Number(b.historicalConfidenceScore);
      const isHighConfidence =
        hcs >= HIGH_CONFIDENCE_THRESHOLD && b.validYearsCount >= HIGH_CONFIDENCE_MIN_YEARS;
      sufficientMarketMatches.push({
        rankedMarket,
        baseline: b,
        hcs,
        isHighConfidence,
      });
    }

    sufficientMarketMatches.sort((a, b) => {
      if (a.rankedMarket.tier !== b.rankedMarket.tier) {
        return a.rankedMarket.tier - b.rankedMarket.tier;
      }
      if (a.isHighConfidence !== b.isHighConfidence) {
        return a.isHighConfidence ? -1 : 1;
      }
      if (
        a.rankedMarket.distanceKm !== null &&
        b.rankedMarket.distanceKm !== null &&
        a.rankedMarket.distanceKm !== b.rankedMarket.distanceKm
      ) {
        return a.rankedMarket.distanceKm - b.rankedMarket.distanceKm;
      }
      if (b.hcs !== a.hcs) return b.hcs - a.hcs;
      return b.baseline.validYearsCount - a.baseline.validYearsCount;
    });

    const chosen = sufficientMarketMatches[0] ?? null;

    if (!chosen) {
      cohortD.push({
        cropNameEn: candidate.cropNameEn,
        cropNameNe: candidate.cropNameNe,
        varietyNameEn: candidate.varietyNameEn,
        varietyNameNe: candidate.varietyNameNe,
        commodityCode: candidate.commodityCode,
        imageUrl: candidate.imageUrl || null,
        productionSystem: candidate.productionSystem,
        maturityDaysRange: [candidate.maturityMin, candidate.maturityMax],
        expectedHarvestMonth: harvestMonth,
        agronomicSuitability,
        marketEvidenceAvailable: false,
        reason:
          "कृषि रूपमा उपयुक्त तर नजिकका वा सन्दर्भ बजारमा पर्याप्त ऐतिहासिक मूल्य तथ्याङ्क उपलब्ध छैन।",
        reasonEn:
          "Agronomically suitable, but sufficient historical market price data is unavailable across local and reference markets.",
      });
      continue;
    }

    const { rankedMarket, baseline, hcs, isHighConfidence } = chosen;
    const medianPrice = Number(baseline.baselineMonthlyMedian);
    const deltaSpi = baseline.deltaSpiPct !== null ? Number(baseline.deltaSpiPct) : null;
    const warnings = buildFallbackWarnings(
      district,
      rankedMarket,
      hcs,
      baseline.validYearsCount,
      localMarketsInDistrict
    );

    const harvestMonthNe = BS_MONTH_NAMES_NE[harvestMonth - 1] ?? String(harvestMonth);
    const harvestMonthEn = BS_MONTH_NAMES_EN[harvestMonth - 1] ?? String(harvestMonth);

    const explanationNe = `${district.nameNe} क्षेत्रका लागि कृषि रूपमा उपयुक्त (${sysLabels.ne})। करिब ${candidate.maturityMin}–${candidate.maturityMax} दिनमा उत्पादन तयार भई ${harvestMonthNe} तिर बजारमा पुग्छ। ${rankedMarket.market.nameNe} बजारको विगत (${baseline.baselineStartYearBs}–${baseline.baselineEndYearBs} वि.सं., ${baseline.validYearsCount} वर्ष) को ऐतिहासिक थोक मध्यिका मूल्य रु. ${medianPrice.toFixed(2)}/${candidate.canonicalUnit} रहेको छ (${NOT_A_PREDICTION_NE})`;
    const explanationEn = `Agronomically suitable for ${district.nameEn} (${sysLabels.en}). Typically matures in ${candidate.maturityMin}–${candidate.maturityMax} days (harvest around ${harvestMonthEn}). Historical wholesale median in ${rankedMarket.market.nameEn} (${baseline.baselineStartYearBs}–${baseline.baselineEndYearBs} BS, ${baseline.validYearsCount} yrs): Rs. ${medianPrice.toFixed(2)}/${candidate.canonicalUnit}. ${NOT_A_PREDICTION_EN}`;

    const marketEvidence: CropMarketEvidence = {
      marketEvidenceAvailable: true,
      marketSlug: rankedMarket.market.publicSlug,
      marketNameEn: rankedMarket.market.nameEn,
      marketNameNe: rankedMarket.market.nameNe,
      distanceKm: rankedMarket.distanceKm,
      isLocalMarket: rankedMarket.isLocalMarket,
      isFallbackMarket: rankedMarket.isFallbackMarket,
      marketScope: rankedMarket.scope,
      historicalDataPeriod: {
        startYearBs: baseline.baselineStartYearBs,
        endYearBs: baseline.baselineEndYearBs,
      },
      validYearsCount: baseline.validYearsCount,
      totalObservationsCount: baseline.totalObservationsCount,
      confidenceScore: hcs,
      isHighConfidence,
      confidenceTierNe: isHighConfidence ? "उच्च ऐतिहासिक तथ्याङ्क" : "मध्यम ऐतिहासिक तथ्याङ्क",
      confidenceTierEn: isHighConfidence ? "High Historical Confidence" : "Moderate Historical Evidence",
      confidenceWarningNe: warnings.warningNe,
      confidenceWarningEn: warnings.warningEn,
      notAPredictionNoticeNe: NOT_A_PREDICTION_NE,
      notAPredictionNoticeEn: NOT_A_PREDICTION_EN,
    };

    const card: RecommendedCrop = {
      cropNameEn: candidate.cropNameEn,
      cropNameNe: candidate.cropNameNe,
      varietyNameEn: candidate.varietyNameEn,
      varietyNameNe: candidate.varietyNameNe,
      commodityCode: candidate.commodityCode,
      canonicalUnit: candidate.canonicalUnit,
      imageUrl: candidate.imageUrl || null,
      productionSystem: candidate.productionSystem,
      maturityDaysRange: [candidate.maturityMin, candidate.maturityMax],
      expectedHarvestMonth: harvestMonth,
      historicalMedianPrice: medianPrice,
      seasonalAdvantagePct: deltaSpi,
      dailyVolatilityPct: baseline.cvDaily !== null ? Number(baseline.cvDaily) : null,
      annualVariabilityPct: baseline.cvAnnual !== null ? Number(baseline.cvAnnual) : null,
      confidenceScore: hcs,
      confidenceTierNe: marketEvidence.confidenceTierNe,
      isOptimalAgronomy: isOptimal,
      explanationNe,
      explanationEn,
      agronomicSuitability,
      marketEvidence,
    };

    if (isOptimal) {
      if (isHighConfidence) {
        cohortA.push(card);
      } else {
        cohortB.push(card);
      }
    } else {
      cohortC.push(card);
    }
  }

  cohortA.sort((a, b) => (b.seasonalAdvantagePct ?? -99) - (a.seasonalAdvantagePct ?? -99));
  cohortB.sort((a, b) => (b.seasonalAdvantagePct ?? -99) - (a.seasonalAdvantagePct ?? -99));
  cohortC.sort((a, b) => (b.seasonalAdvantagePct ?? -99) - (a.seasonalAdvantagePct ?? -99));

  const hasRecommendations = cohortA.length > 0 || cohortB.length > 0 || cohortC.length > 0;
  const hasAgronomicMatches = hasRecommendations || cohortD.length > 0;

  return {
    success: true,
    context: {
      district: district.nameNe,
      districtEn: district.nameEn,
      districtSlug: district.slug,
      municipality: municipality ? municipality.nameNe : null,
      municipalityEn: municipality ? municipality.nameEn : null,
      agroZone: district.defaultAgroZone,
      elevationMeters: elevation,
      irrigationStatus: irrigation,
      plantingMonth,
      selectedMarket: selectedMarketSummary,
      marketEvidenceAvailable: sufficientRankedMarkets.length > 0 && hasRecommendations,
      notAPredictionNoticeNe: NOT_A_PREDICTION_NE,
      notAPredictionNoticeEn: NOT_A_PREDICTION_EN,
    },
    cohort_a: cohortA,
    cohort_b: cohortB,
    cohort_c: cohortC,
    cohort_d: cohortD,
    diagnostics,
    hasRecommendations,
    hasAgronomicMatches,
  };
}
