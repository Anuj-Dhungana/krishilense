import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

process.env.DATABASE_URL = "postgresql://ci_test:ci_test@127.0.0.1:5432/krishilens_test";
process.env.DATABASE_URL_UNPOOLED = "postgresql://ci_test:ci_test@127.0.0.1:5432/krishilens_test";

import {
  generateRecommendations,
  recommendationRequestSchema,
  type CropCalendarCandidate,
  type DistrictRecord,
  type MarketRecord,
  type SeasonalBaselineRecord,
} from "../src/lib/recommendations/engine";

const KATHMANDU_DISTRICT: DistrictRecord = {
  id: 4,
  slug: "kathmandu",
  nameEn: "Kathmandu",
  nameNe: "काठमाडौं",
  provinceId: 3,
  provinceNameEn: "Bagmati Province",
  provinceNameNe: "बागमती प्रदेश",
  defaultAgroZone: "MID_HILLS",
  averageElevationMeters: 1350,
};

const JHAPA_DISTRICT: DistrictRecord = {
  id: 1,
  slug: "jhapa",
  nameEn: "Jhapa",
  nameNe: "झापा",
  provinceId: 1,
  provinceNameEn: "Koshi Province",
  provinceNameNe: "कोशी प्रदेश",
  defaultAgroZone: "TERAI",
  averageElevationMeters: 120,
};

const KAVRE_DISTRICT: DistrictRecord = {
  id: 5,
  slug: "kavrepalanchok",
  nameEn: "Kavrepalanchok",
  nameNe: "काभ्रेपलाञ्चोक",
  provinceId: 3,
  provinceNameEn: "Bagmati Province",
  provinceNameNe: "बागमती प्रदेश",
  defaultAgroZone: "MID_HILLS",
  averageElevationMeters: 950,
};

const MARKETS: MarketRecord[] = [
  {
    id: 1,
    publicSlug: "kalimati",
    nameEn: "Kalimati Fruits & Vegetable Market",
    nameNe: "कालिमाटी फलफूल तथा तरकारी बजार",
    municipalityId: 1,
    municipalitySlug: "kathmandu-metro",
    districtId: 4,
    districtSlug: "kathmandu",
    districtNameEn: "Kathmandu",
    districtNameNe: "काठमाडौं",
    provinceId: 3,
    provinceNameEn: "Bagmati Province",
    provinceNameNe: "बागमती प्रदेश",
    agroZone: "MID_HILLS",
    elevationMeters: 1310,
    latitude: "27.698500",
    longitude: "85.301200",
    isFederalHub: true,
  },
  {
    id: 2,
    publicSlug: "birtamod",
    nameEn: "Birtamod Agriculture Wholesale Market",
    nameNe: "बिर्तामोड कृषि थोक बजार",
    municipalityId: 2,
    municipalitySlug: "birtamod-mun",
    districtId: 1,
    districtSlug: "jhapa",
    districtNameEn: "Jhapa",
    districtNameNe: "झापा",
    provinceId: 1,
    provinceNameEn: "Koshi Province",
    provinceNameNe: "कोशी प्रदेश",
    agroZone: "TERAI",
    elevationMeters: 125,
    latitude: "26.633300",
    longitude: "87.983300",
    isFederalHub: true,
  },
  {
    id: 3,
    publicSlug: "dharan",
    nameEn: "Dharan Agriculture Market Center",
    nameNe: "धरान कृषि बजार केन्द्र",
    municipalityId: 4,
    municipalitySlug: "dharan-submetro",
    districtId: 2,
    districtSlug: "sunsari",
    districtNameEn: "Sunsari",
    districtNameNe: "सुनसरी",
    provinceId: 1,
    provinceNameEn: "Koshi Province",
    provinceNameNe: "कोशी प्रदेश",
    agroZone: "TERAI",
    elevationMeters: 350,
    latitude: "26.812400",
    longitude: "87.283500",
    isFederalHub: true,
  },
];

const CANDIDATES: CropCalendarCandidate[] = [
  {
    calendarId: 1,
    varietySystemId: 10,
    productionSystem: "OPEN_FIELD",
    agroZone: "TERAI",
    altMin: 80,
    altMax: 800,
    sowStart: 5,
    sowEnd: 6,
    lateGraceDays: 15,
    referenceDocument: "AITC Krishi Diary 2082/2083",
    varietyId: 100,
    varietySlug: "tomato-hybrid-open",
    varietyNameEn: "Tomato (Hybrid Open Field)",
    varietyNameNe: "गोलभेंडा (उन्नत खुल्ला)",
    maturityMin: 85,
    maturityMax: 95,
    cropId: 1,
    cropSlug: "tomato",
    cropNameEn: "Tomato",
    cropNameNe: "गोलभेंडा",
    baseWater: "HIGH_IRRIGATED",
    commodityId: 101,
    commodityCode: "101.1",
    canonicalUnit: "kg",
    imageUrl: null,
  },
  {
    calendarId: 2,
    varietySystemId: 20,
    productionSystem: "PLASTIC_TUNNEL",
    agroZone: "MID_HILLS",
    altMin: 800,
    altMax: 1700,
    sowStart: 11,
    sowEnd: 12,
    lateGraceDays: 15,
    referenceDocument: "AITC Krishi Diary 2082/2083",
    varietyId: 101,
    varietySlug: "tomato-srijana",
    varietyNameEn: "Tomato Srijana (Tunnel)",
    varietyNameNe: "गोलभेंडा सृजना (टनेल)",
    maturityMin: 80,
    maturityMax: 90,
    cropId: 1,
    cropSlug: "tomato",
    cropNameEn: "Tomato",
    cropNameNe: "गोलभेंडा",
    baseWater: "HIGH_IRRIGATED",
    commodityId: 102,
    commodityCode: "102.2",
    canonicalUnit: "kg",
    imageUrl: null,
  },
  {
    calendarId: 3,
    varietySystemId: 21,
    productionSystem: "OPEN_FIELD",
    agroZone: "MID_HILLS",
    altMin: 800,
    altMax: 1700,
    sowStart: 11,
    sowEnd: 12,
    lateGraceDays: 15,
    referenceDocument: "AITC Krishi Diary 2082/2083",
    varietyId: 101,
    varietySlug: "tomato-srijana",
    varietyNameEn: "Tomato Srijana (Open Field)",
    varietyNameNe: "गोलभेंडा सृजना (खुल्ला)",
    maturityMin: 85,
    maturityMax: 95,
    cropId: 1,
    cropSlug: "tomato",
    cropNameEn: "Tomato",
    cropNameNe: "गोलभेंडा",
    baseWater: "HIGH_IRRIGATED",
    commodityId: 101,
    commodityCode: "101.1",
    canonicalUnit: "kg",
    imageUrl: null,
  },
];

function makeBaseline(
  marketId: number,
  commodityId: number,
  bsMonth: number,
  overrides?: Partial<SeasonalBaselineRecord>
): SeasonalBaselineRecord {
  return {
    marketId,
    ampisCommodityId: commodityId,
    bsMonth,
    baselineStartYearBs: 2075,
    baselineEndYearBs: 2081,
    baselineMonthlyMedian: "55.00",
    deltaSpiPct: "12.50",
    cvDaily: "18.00",
    cvAnnual: "14.00",
    validYearsCount: 6,
    totalObservationsCount: 150,
    historicalConfidenceScore: "88.00",
    ...overrides,
  };
}

test("1. Kathmandu district selects Kalimati as local market without fallback warning", () => {
  // Planting month 11 (Falgun) + ~3 months (85-95 days) -> harvest month 2 (Jestha)
  const baselines: SeasonalBaselineRecord[] = [
    makeBaseline(1, 102, 2, { baselineStartYearBs: 2070, baselineEndYearBs: 2080, validYearsCount: 10, historicalConfidenceScore: "95.00" }),
  ];

  const result = generateRecommendations({
    district: KATHMANDU_DISTRICT,
    irrigation: "IRRIGATED",
    plantingMonth: 11,
    candidates: CANDIDATES,
    markets: MARKETS,
    baselines,
  });

  assert.equal(result.context.districtSlug, "kathmandu");
  assert.equal(result.context.selectedMarket?.slug, "kalimati");
  assert.equal(result.context.selectedMarket?.isLocalMarket, true);
  assert.equal(result.context.selectedMarket?.isFallbackMarket, false);
  assert.equal(result.context.selectedMarket?.distanceKm, 0);
  assert.equal(result.context.selectedMarket?.confidenceWarningEn, null);
  assert.equal(result.cohort_a.length, 1);
  assert.equal(result.cohort_a[0].marketEvidence.marketSlug, "kalimati");
  assert.match(result.cohort_a[0].explanationEn, /not a forecast or guarantee/i);
});

test("2. Jhapa district selects local Birtamod market when sufficient data exists (instead of Kalimati)", () => {
  // Planting month 6 (Ashwin) + 3 months -> harvest month 9 (Poush)
  const baselines: SeasonalBaselineRecord[] = [
    makeBaseline(1, 101, 9, { baselineMonthlyMedian: "48.00", validYearsCount: 10, historicalConfidenceScore: "96.00" }),
    makeBaseline(2, 101, 9, { baselineMonthlyMedian: "38.00", validYearsCount: 5, historicalConfidenceScore: "85.00" }),
  ];

  const result = generateRecommendations({
    district: JHAPA_DISTRICT,
    irrigation: "IRRIGATED",
    plantingMonth: 6,
    candidates: CANDIDATES,
    markets: MARKETS,
    baselines,
  });

  assert.equal(result.context.selectedMarket?.slug, "birtamod");
  assert.equal(result.context.selectedMarket?.isLocalMarket, true);
  assert.equal(result.context.selectedMarket?.isFallbackMarket, false);
  assert.equal(result.context.selectedMarket?.distanceKm, 0);
  assert.equal(result.cohort_a.length, 1);
  assert.equal(result.cohort_a[0].marketEvidence.marketSlug, "birtamod");
  assert.equal(result.cohort_a[0].historicalMedianPrice, 38);
});

test("3. District without local market data falls back transparently with warning and null distance when coords absent", () => {
  // Kavrepalanchok has no market in MARKETS; Kalimati is in same Bagmati province
  const baselines: SeasonalBaselineRecord[] = [
    makeBaseline(1, 102, 2, { validYearsCount: 8, historicalConfidenceScore: "92.00" }),
  ];

  const result = generateRecommendations({
    district: KAVRE_DISTRICT,
    irrigation: "IRRIGATED",
    plantingMonth: 11,
    candidates: CANDIDATES,
    markets: MARKETS,
    baselines,
  });

  assert.equal(result.context.selectedMarket?.slug, "kalimati");
  assert.equal(result.context.selectedMarket?.isLocalMarket, false);
  assert.equal(result.context.selectedMarket?.isFallbackMarket, true);
  assert.equal(result.context.selectedMarket?.distanceKm, null);
  assert.ok(result.context.selectedMarket?.confidenceWarningEn?.includes("Kalimati"));
  assert.ok(result.context.selectedMarket?.confidenceWarningEn?.includes("not local"));
  assert.equal(result.cohort_a[0].marketEvidence.isFallbackMarket, true);
});

test("4. Multiple markets with different confidence levels: skips insufficient nearest market and selects sufficient regional market", () => {
  // Jhapa's local Birtamod has only 1 valid year & HCS 25 (insufficient).
  // Dharan (Koshi province, ~72 km) has 5 valid years & HCS 86 (sufficient).
  // Kalimati (Bagmati, ~294 km) has 10 valid years & HCS 95.
  const baselines: SeasonalBaselineRecord[] = [
    makeBaseline(2, 101, 9, { validYearsCount: 1, historicalConfidenceScore: "25.00", baselineMonthlyMedian: "35.00" }),
    makeBaseline(3, 101, 9, { validYearsCount: 5, historicalConfidenceScore: "86.00", baselineMonthlyMedian: "42.00" }),
    makeBaseline(1, 101, 9, { validYearsCount: 10, historicalConfidenceScore: "95.00", baselineMonthlyMedian: "52.00" }),
  ];

  const result = generateRecommendations({
    district: JHAPA_DISTRICT,
    irrigation: "IRRIGATED",
    plantingMonth: 6,
    candidates: CANDIDATES,
    markets: MARKETS,
    baselines,
  });

  assert.equal(result.context.selectedMarket?.slug, "dharan");
  assert.equal(result.context.selectedMarket?.isFallbackMarket, true);
  assert.ok((result.context.selectedMarket?.distanceKm ?? 0) > 0);
  assert.equal(result.cohort_a[0].marketEvidence.marketSlug, "dharan");
  assert.equal(result.cohort_a[0].historicalMedianPrice, 42);
  assert.ok(result.cohort_a[0].marketEvidence.confidenceWarningEn?.includes("Birtamod"));
  assert.ok(result.cohort_a[0].marketEvidence.confidenceWarningEn?.includes("Dharan"));

  // Also check moderate confidence (3 yrs, HCS 55) falls into Cohort B with confidence warning
  const moderateOnly = generateRecommendations({
    district: JHAPA_DISTRICT,
    irrigation: "IRRIGATED",
    plantingMonth: 6,
    candidates: CANDIDATES,
    markets: MARKETS,
    baselines: [
      makeBaseline(2, 101, 9, { validYearsCount: 3, historicalConfidenceScore: "58.00", baselineMonthlyMedian: "39.00" }),
    ],
  });
  assert.equal(moderateOnly.cohort_a.length, 0);
  assert.equal(moderateOnly.cohort_b.length, 1);
  assert.equal(moderateOnly.cohort_b[0].marketEvidence.marketSlug, "birtamod");
  assert.ok(moderateOnly.cohort_b[0].marketEvidence.confidenceWarningEn?.includes("Moderate historical confidence"));
});

test("5. Multiple calendars and cultivation systems for one crop variety are evaluated before deduplication", () => {
  // Variety 101 ("tomato-srijana") has BOTH PLASTIC_TUNNEL (102.2) and OPEN_FIELD (101.1),
  // plus an out-of-season calendar BEFORE a cross-year matching calendar (12 -> 1) on OPEN_FIELD.
  const multiCalendarCandidates: CropCalendarCandidate[] = [
    ...CANDIDATES,
    {
      ...CANDIDATES[2],
      calendarId: 99,
      sowStart: 4,
      sowEnd: 5, // Out of season for month 1
    },
    {
      ...CANDIDATES[2],
      calendarId: 100,
      sowStart: 12,
      sowEnd: 1, // Cross-year Chaitra -> Baisakh matches month 1
    },
  ];

  // Month 12 (Chaitra) matches BOTH PLASTIC_TUNNEL (sow 11-12 -> harvest month 3)
  // AND OPEN_FIELD (sow 12-1 -> harvest month 3)
  const baselines: SeasonalBaselineRecord[] = [
    makeBaseline(1, 101, 3, { baselineMonthlyMedian: "45.00" }),
    makeBaseline(1, 102, 3, { baselineMonthlyMedian: "62.00" }),
  ];

  const result = generateRecommendations({
    district: KATHMANDU_DISTRICT,
    irrigation: "IRRIGATED",
    plantingMonth: 12,
    candidates: multiCalendarCandidates,
    markets: MARKETS,
    baselines,
  });

  // Both cultivation systems of the same variety are preserved!
  assert.equal(result.cohort_a.length, 2);
  const systems = result.cohort_a.map((c) => c.productionSystem).sort();
  assert.deepEqual(systems, ["OPEN_FIELD", "PLASTIC_TUNNEL"]);

  // And in month 1 (Baisakh), cross-year calendar (12->1) matches even though an earlier row (4->5) did not!
  const baisakhResult = generateRecommendations({
    district: KATHMANDU_DISTRICT,
    irrigation: "IRRIGATED",
    plantingMonth: 1,
    candidates: multiCalendarCandidates,
    markets: MARKETS,
    baselines: [makeBaseline(1, 101, 4, { baselineMonthlyMedian: "50.00" })],
  });
  assert.equal(baisakhResult.cohort_a.length, 1);
  assert.equal(baisakhResult.cohort_a[0].productionSystem, "OPEN_FIELD");
  assert.deepEqual(baisakhResult.cohort_a[0].agronomicSuitability.sowingWindowBs, [12, 1]);
});

test("6, 7, 8. Zod validation and HTTP 400 responses reject invalid district, planting month, and irrigation status", async () => {
  // Ensure db module check does not fail if test runs without .env
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const { POST } = await import("../src/app/api/recommendations/route");

  // 6. Invalid / empty district_slug
  assert.equal(
    recommendationRequestSchema.safeParse({
      district_slug: "",
      irrigation_status: "IRRIGATED",
      planting_month: 6,
    }).success,
    false
  );

  // 7. Invalid planting_month (0, 13, 1.5, "abc", empty)
  for (const badMonth of [0, 13, 1.5, "abc", "", null, undefined]) {
    const res = recommendationRequestSchema.safeParse({
      district_slug: "jhapa",
      irrigation_status: "IRRIGATED",
      planting_month: badMonth,
    });
    assert.equal(res.success, false, `Expected planting_month=${String(badMonth)} to fail`);
  }

  // 8. Invalid irrigation_status
  for (const badIrrigation of ["DRIP", "", null, "rainfed"]) {
    const res = recommendationRequestSchema.safeParse({
      district_slug: "jhapa",
      irrigation_status: badIrrigation,
      planting_month: 6,
    });
    assert.equal(res.success, false, `Expected irrigation_status=${String(badIrrigation)} to fail`);
  }

  // Verify actual HTTP 400 responses from POST handler (never substitutes defaults)
  const reqBadMonth = new NextRequest("http://localhost/api/recommendations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      district_slug: "jhapa",
      irrigation_status: "IRRIGATED",
      planting_month: 13,
    }),
  });
  const respBadMonth = await POST(reqBadMonth);
  assert.equal(respBadMonth.status, 400);

  const reqBadIrrigation = new NextRequest("http://localhost/api/recommendations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      district_slug: "jhapa",
      irrigation_status: "FLOODED",
      planting_month: 6,
    }),
  });
  const respBadIrrigation = await POST(reqBadIrrigation);
  assert.equal(respBadIrrigation.status, 400);

  const reqMissingDistrict = new NextRequest("http://localhost/api/recommendations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      irrigation_status: "IRRIGATED",
      planting_month: 6,
    }),
  });
  const respMissingDistrict = await POST(reqMissingDistrict);
  assert.equal(respMissingDistrict.status, 400);
});

test("9. Missing or insufficient historical baselines return agronomically suitable crops in Cohort D without fabricated prices", () => {
  const result = generateRecommendations({
    district: JHAPA_DISTRICT,
    irrigation: "IRRIGATED",
    plantingMonth: 6,
    candidates: CANDIDATES,
    markets: MARKETS,
    baselines: [
      // Insufficient baseline (only 1 year, HCS 20)
      makeBaseline(2, 101, 9, { validYearsCount: 1, historicalConfidenceScore: "20.00" }),
    ],
  });

  assert.equal(result.hasRecommendations, false);
  assert.equal(result.hasAgronomicMatches, true);
  assert.equal(result.context.selectedMarket, null);
  assert.equal(result.context.marketEvidenceAvailable, false);
  assert.equal(result.cohort_a.length, 0);
  assert.equal(result.cohort_b.length, 0);
  assert.equal(result.cohort_c.length, 0);
  assert.equal(result.cohort_d.length, 1);
  assert.equal(result.cohort_d[0].marketEvidenceAvailable, false);
  assert.equal(result.cohort_d[0].commodityCode, "101.1");
  assert.equal(result.cohort_d[0].agronomicSuitability.isOptimal, true);
});

test("10. Municipality elevation override, water stress, altitude buffer, grace-month timing, and malformed JSON handling", async () => {
  const { POST } = await import("../src/app/api/recommendations/route");

  // Malformed JSON returns 400
  const badJsonReq = new NextRequest("http://localhost/api/recommendations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{not-valid-json",
  });
  const badJsonRes = await POST(badJsonReq);
  assert.equal(badJsonRes.status, 400);

  // RAINFED excludes HIGH_IRRIGATED tomato; SEMI_IRRIGATED places it into Cohort C (conditional agronomy)
  const baselines: SeasonalBaselineRecord[] = [
    makeBaseline(1, 101, 9, { validYearsCount: 6, historicalConfidenceScore: "90.00" }),
  ];

  const rainfed = generateRecommendations({
    district: JHAPA_DISTRICT,
    irrigation: "RAINFED",
    plantingMonth: 6,
    candidates: CANDIDATES,
    markets: MARKETS,
    baselines,
  });
  assert.equal(rainfed.cohort_a.length + rainfed.cohort_b.length + rainfed.cohort_c.length, 0);
  assert.ok(rainfed.diagnostics.some((d) => d.includes("सिँचाइ")));

  const semiIrrigated = generateRecommendations({
    district: JHAPA_DISTRICT,
    irrigation: "SEMI_IRRIGATED",
    plantingMonth: 6,
    candidates: CANDIDATES,
    markets: MARKETS,
    baselines,
  });
  assert.equal(semiIrrigated.cohort_c.length, 1);
  assert.equal(semiIrrigated.cohort_c[0].agronomicSuitability.waterFit, 1);

  // Municipality elevation (720m within ±150m of 800..1700) + wrap-around grace month (sowEnd=12 -> month=1) -> Cohort C
  const munResult = generateRecommendations({
    district: KATHMANDU_DISTRICT,
    municipality: {
      id: 1,
      districtId: KATHMANDU_DISTRICT.id,
      slug: "kathmandu-metro",
      nameEn: "Kathmandu Metro",
      nameNe: "काठमाडौं महानगर",
      elevationMeters: 720,
    },
    irrigation: "IRRIGATED",
    plantingMonth: 1,
    candidates: CANDIDATES,
    markets: MARKETS,
    baselines: [makeBaseline(1, 102, 4, { validYearsCount: 6, historicalConfidenceScore: "90.00" })],
  });
  assert.equal(munResult.context.elevationMeters, 720);
  assert.equal(munResult.context.selectedMarket?.marketScope, "LOCAL_MUNICIPALITY");
  assert.equal(munResult.cohort_c.length, 1);
  assert.equal(munResult.cohort_c[0].agronomicSuitability.zoneFit, 1);
  assert.equal(munResult.cohort_c[0].agronomicSuitability.timingFit, 1);
});
