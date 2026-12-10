import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  parseAmpisHtml,
  parseAmpisHtmlWithDiagnostics,
} from "../src/lib/ingestion/parsers/ampis-parser";
import { parseNepaleseNumber, normalizeUnit } from "../src/lib/ingestion/sanitizer";
import {
  formatZeroRowsDiagnostics,
  ingestMarketHtml,
  redactUrlSecrets,
  runMultiMarketIngestion,
  type ActivePriceRecord,
  type CatalogCommodity,
  type CatalogMarket,
  type IngestionRepository,
  type IngestionTx,
  type QuarantinedRowInput,
} from "../src/lib/ingestion/ingest-service";

interface InMemoryDbState {
  nextBatchId: number;
  nextObsId: number;
  nextPriceId: number;
  batches: Array<{
    id: number;
    sourceAdapter: string;
    status: string;
    recordsExtractedCount: number;
    recordsAcceptedCount: number;
    recordsQuarantinedCount: number;
    errorLog: string | null;
  }>;
  quarantined: Array<{ batchId: number } & QuarantinedRowInput>;
  observations: Array<{
    id: number;
    batchId: number;
    marketId: number;
    ampisCommodityId: number;
    observedDateAd: string;
    observedPricePrimary: string;
    sourceSystem: string;
  }>;
  prices: Array<
    ActivePriceRecord & {
      bsYear: number;
      bsMonth: number;
      bsDay: number;
      supersededById: number | null;
      supersededAt: Date | null;
      supersededReason: string | null;
    }
  >;
}

function createFakeRepo(options?: {
  markets?: CatalogMarket[];
  commodities?: CatalogCommodity[];
  seedPrices?: InMemoryDbState["prices"];
  seedObservations?: InMemoryDbState["observations"];
  forceInvalidObservationId?: boolean;
  failOnCanonicalInsertCall?: number;
}): { repo: IngestionRepository; state: InMemoryDbState } {
  const markets = options?.markets ?? [
    { id: 1, publicSlug: "kalimati", nameNe: "कालिमाटी" },
    { id: 2, publicSlug: "pokhara", nameNe: "पोखरा" },
  ];
  const commodities = options?.commodities ?? [
    { id: 10, code: "101.1", nameNe: "गोलभेंडा ठुलो (नेपाली)", canonicalUnit: "kg" },
    { id: 11, code: "202.1", nameNe: "केरा (झापाली)", canonicalUnit: "dozen" },
  ];

  const state: InMemoryDbState = {
    nextBatchId: 100,
    nextObsId: 500,
    nextPriceId: 1000,
    batches: [],
    quarantined: [],
    observations: options?.seedObservations ? structuredClone(options.seedObservations) : [],
    prices: options?.seedPrices ? structuredClone(options.seedPrices) : [],
  };

  let canonicalInsertCount = 0;

  const repo: IngestionRepository = {
    async loadCatalog() {
      return {
        marketsBySlug: new Map(markets.map((m) => [m.publicSlug, m])),
        commoditiesByNameNe: new Map(commodities.map((c) => [c.nameNe.trim(), c])),
      };
    },

    async runInTransaction<T>(fn: (tx: IngestionTx) => Promise<T>): Promise<T> {
      // Snapshot state for true rollback simulation if the transaction throws
      const snapshot = structuredClone(state);
      try {
        const tx: IngestionTx = {
          async createBatch(input) {
            const id = ++state.nextBatchId;
            state.batches.push({
              id,
              sourceAdapter: input.sourceAdapter,
              status: input.status,
              recordsExtractedCount: input.recordsExtractedCount,
              recordsAcceptedCount: input.recordsAcceptedCount,
              recordsQuarantinedCount: input.recordsQuarantinedCount,
              errorLog: input.errorLog ?? null,
            });
            return { id };
          },

          async updateBatchCounts(batchId, counts) {
            const batch = state.batches.find((b) => b.id === batchId);
            if (batch) {
              batch.status = counts.status;
              batch.recordsAcceptedCount = counts.recordsAcceptedCount;
              batch.recordsQuarantinedCount = counts.recordsQuarantinedCount;
              batch.errorLog = counts.errorLog ?? null;
            }
          },

          async insertQuarantined(batchId, rows) {
            for (const row of rows) {
              state.quarantined.push({ batchId, ...row });
            }
          },

          async insertSourceObservation(input) {
            if (options?.forceInvalidObservationId) {
              return { id: 0 };
            }
            const id = ++state.nextObsId;
            state.observations.push({
              id,
              batchId: input.batchId,
              marketId: input.marketId,
              ampisCommodityId: input.ampisCommodityId,
              observedDateAd: input.observedDateAd,
              observedPricePrimary: input.observedPricePrimary,
              sourceSystem: input.sourceSystem,
            });
            return { id };
          },

          async findCurrentCanonicalPrice(marketId, ampisCommodityId, dateAd) {
            return (
              state.prices.find(
                (p) =>
                  p.marketId === marketId &&
                  p.ampisCommodityId === ampisCommodityId &&
                  p.dateAd === dateAd &&
                  p.isCurrent
              ) ?? null
            );
          },

          async supersedeCanonicalPrice(existingId, supersededAt, reason) {
            const existing = state.prices.find((p) => p.id === existingId);
            if (existing) {
              existing.isCurrent = false;
              existing.supersededAt = supersededAt;
              existing.supersededReason = reason;
            }
          },

          async insertCanonicalPrice(input) {
            canonicalInsertCount++;
            if (
              options?.failOnCanonicalInsertCall &&
              canonicalInsertCount === options.failOnCanonicalInsertCall
            ) {
              throw new Error("Simulated DB constraint/write failure");
            }
            const duplicateActive = state.prices.some(
              (p) =>
                p.marketId === input.marketId &&
                p.ampisCommodityId === input.ampisCommodityId &&
                p.dateAd === input.dateAd &&
                p.isCurrent &&
                input.isCurrent
            );
            if (duplicateActive) {
              throw new Error("Unique constraint violation: unq_active_canonical_daily");
            }
            const obsExists = state.observations.some((o) => o.id === input.sourceObservationId);
            if (!obsExists) {
              throw new Error(`Foreign key violation: source_observation_id=${input.sourceObservationId} missing`);
            }

            const id = ++state.nextPriceId;
            state.prices.push({
              id,
              marketId: input.marketId,
              ampisCommodityId: input.ampisCommodityId,
              dateAd: input.dateAd,
              bsYear: input.bsYear,
              bsMonth: input.bsMonth,
              bsDay: input.bsDay,
              minPrice: input.minPrice,
              maxPrice: input.maxPrice,
              representativePrice: input.representativePrice,
              priceMeasureType: input.priceMeasureType,
              canonicalUnit: input.canonicalUnit,
              sourceSystem: input.sourceSystem,
              sourceLabel: input.sourceLabel,
              version: input.version,
              isCurrent: input.isCurrent,
              sourceObservationId: input.sourceObservationId,
              supersededById: null,
              supersededAt: null,
              supersededReason: null,
            });
            return { id };
          },

          async linkSupersededBy(existingId, supersededById) {
            const existing = state.prices.find((p) => p.id === existingId);
            if (existing) {
              existing.supersededById = supersededById;
            }
          },
        };

        return await fn(tx);
      } catch (err) {
        // Restore state on rollback
        state.nextBatchId = snapshot.nextBatchId;
        state.nextObsId = snapshot.nextObsId;
        state.nextPriceId = snapshot.nextPriceId;
        state.batches = snapshot.batches;
        state.quarantined = snapshot.quarantined;
        state.observations = snapshot.observations;
        state.prices = snapshot.prices;
        throw err;
      }
    },

    async recordFailedBatch(input) {
      const id = ++state.nextBatchId;
      state.batches.push({
        id,
        sourceAdapter: input.sourceAdapter,
        status: input.status ?? "FAILED",
        recordsExtractedCount: input.recordsExtractedCount,
        recordsAcceptedCount: 0,
        recordsQuarantinedCount: input.recordsQuarantinedCount,
        errorLog: input.errorLog,
      });
      if (input.quarantined) {
        for (const q of input.quarantined) {
          state.quarantined.push({ batchId: id, ...q });
        }
      }
      return { id };
    },
  };

  return { repo, state };
}

function buildAmpisTableHtml(
  rows: Array<{
    name: string;
    unit: string;
    min: string;
    max: string;
    avg: string;
    category?: string;
  }>
): string {
  const category = rows[0]?.category ?? "तरकारी";
  const trs = rows
    .map(
      (r) => `
      <tr>
        <td class="views-field views-field-field-market-rate-commodity">${r.name}</td>
        <td class="views-field views-field-field-market-rate-unit">${r.unit}</td>
        <td class="views-field views-field-field-market-rate-minimum">${r.min}</td>
        <td class="views-field views-field-field-market-rate-maximum">${r.max}</td>
        <td class="views-field views-field-views-conditional-field-1">${r.avg}</td>
      </tr>`
    )
    .join("\n");

  return `<html><body><table><caption>${category}</caption><tbody>${trs}</tbody></table></body></html>`;
}

test("1. Correct source-observation linkage (no hardcoded ID=1 or cross-market reuse)", async () => {
  const { repo, state } = createFakeRepo({
    // Seed an unrelated historical observation with id=1 to prove it is never reused
    seedObservations: [
      {
        id: 1,
        batchId: 1,
        marketId: 99,
        ampisCommodityId: 99,
        observedDateAd: "2020-01-01",
        observedPricePrimary: "10.00",
        sourceSystem: "OLD_SEED",
      },
    ],
  });

  const kalimatiHtml = buildAmpisTableHtml([
    { name: "गोलभेंडा ठुलो (नेपाली)", unit: "के.जी.", min: "५०", max: "६०", avg: "५५" },
  ]);
  const pokharaHtml = buildAmpisTableHtml([
    { name: "गोलभेंडा ठुलो (नेपाली)", unit: "kg", min: "60", max: "70", avg: "65" },
  ]);

  const summary = await runMultiMarketIngestion({
    marketSlugs: ["kalimati", "pokhara"],
    repo,
    dateParts: {
      now: new Date("2026-12-04T04:15:00Z"),
      dateAdStr: "2026-12-04",
      bsYear: 2083,
      bsMonth: 8,
      bsDay: 19,
    },
    fetchMarketPayload: async (slug) => ({
      rawPayload: slug === "kalimati" ? kalimatiHtml : pokharaHtml,
      sourceDatasetIdentifier: `ampis:${slug}`,
      storageKey: `ampis/${slug}/2026-12-04`,
    }),
  });

  assert.equal(summary.status, "SUCCESS");
  assert.equal(summary.exitCode, 0);
  assert.equal(state.prices.length, 2);

  for (const price of state.prices) {
    assert.notEqual(price.sourceObservationId, 1);
    const linkedObs = state.observations.find((o) => o.id === price.sourceObservationId);
    assert.ok(linkedObs, "Canonical price must link to a real source observation");
    assert.equal(linkedObs.marketId, price.marketId);
    assert.equal(linkedObs.ampisCommodityId, price.ampisCommodityId);
    assert.equal(linkedObs.observedPricePrimary, price.representativePrice);
  }
});

test("2. Missing source observation aborts transaction without leaving partial prices", async () => {
  const { repo, state } = createFakeRepo({ forceInvalidObservationId: true });

  const html = buildAmpisTableHtml([
    { name: "गोलभेंडा ठुलो (नेपाली)", unit: "kg", min: "50", max: "60", avg: "55" },
  ]);

  await assert.rejects(
    () =>
      ingestMarketHtml(repo, {
        marketSlug: "kalimati",
        sourceAdapter: "AMPIS_PORTAL",
        sourceSystem: "AMPIS",
        sourceDatasetIdentifier: "ampis:kalimati",
        storageKey: "ampis/kalimati/2026-12-04",
        rawPayload: html,
        fetchedAt: new Date("2026-12-04T04:15:00Z"),
        dateAd: "2026-12-04",
        bsYear: 2083,
        bsMonth: 8,
        bsDay: 19,
      }),
    /Missing valid source observation ID/
  );

  assert.equal(state.prices.length, 0);
  assert.equal(state.observations.length, 0);
});

test("3. Malformed AMPIS data is rejected and sanitizer rejects partial numeric garbage", async () => {
  assert.equal(parseNepaleseNumber("100abc"), null);
  assert.equal(parseNepaleseNumber("12.34.56"), null);
  assert.equal(parseNepaleseNumber("N/A"), null);
  assert.equal(parseNepaleseNumber("रु. १,२५०.५०/-"), 1250.5);
  assert.equal(normalizeUnit(""), "");

  const { repo, state } = createFakeRepo();
  const malformedHtml = "<html><body><div>503 Service Unavailable</div></body></html>";
  assert.equal(parseAmpisHtml(malformedHtml).length, 0);

  const res = await ingestMarketHtml(repo, {
    marketSlug: "kalimati",
    sourceAdapter: "AMPIS_PORTAL",
    sourceSystem: "AMPIS",
    sourceDatasetIdentifier: "ampis:kalimati",
    storageKey: "ampis/kalimati/2026-12-04",
    rawPayload: malformedHtml,
    fetchedAt: new Date("2026-12-04T04:15:00Z"),
    dateAd: "2026-12-04",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 19,
  });

  assert.equal(res.status, "FAILED");
  assert.equal(state.prices.length, 0);
  assert.equal(state.batches.at(-1)?.status, "FAILED");
});

test("4. Invalid price values, unknown commodities, and unit mismatches are quarantined", async () => {
  const { repo, state } = createFakeRepo();
  const html = buildAmpisTableHtml([
    // Negative price
    { name: "गोलभेंडा ठुलो (नेपाली)", unit: "kg", min: "-10", max: "50", avg: "20" },
    // Unit mismatch (banana expects dozen, got kg)
    { name: "केरा (झापाली)", unit: "kg", min: "80", max: "100", avg: "90" },
    // Unknown commodity
    { name: "अज्ञात वस्तु", unit: "kg", min: "10", max: "20", avg: "15" },
  ]);

  const res = await ingestMarketHtml(repo, {
    marketSlug: "kalimati",
    sourceAdapter: "AMPIS_PORTAL",
    sourceSystem: "AMPIS",
    sourceDatasetIdentifier: "ampis:kalimati",
    storageKey: "ampis/kalimati/2026-12-04",
    rawPayload: html,
    fetchedAt: new Date("2026-12-04T04:15:00Z"),
    dateAd: "2026-12-04",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 19,
  });

  assert.equal(res.status, "FAILED");
  assert.equal(res.acceptedCount, 0);
  assert.equal(res.quarantinedCount, 3);
  assert.equal(state.prices.length, 0);
  assert.equal(state.quarantined.length, 3);

  // Also test max < min and rep > max
  const invalidRangeHtml = buildAmpisTableHtml([
    { name: "गोलभेंडा ठुलो (नेपाली)", unit: "kg", min: "70", max: "50", avg: "60" },
    { name: "केरा (झापाली)", unit: "dozen", min: "80", max: "100", avg: "120" },
  ]);
  const res2 = await ingestMarketHtml(repo, {
    marketSlug: "kalimati",
    sourceAdapter: "AMPIS_PORTAL",
    sourceSystem: "AMPIS",
    sourceDatasetIdentifier: "ampis:kalimati",
    storageKey: "ampis/kalimati/2026-12-04",
    rawPayload: invalidRangeHtml,
    fetchedAt: new Date("2026-12-04T04:15:00Z"),
    dateAd: "2026-12-04",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 19,
  });

  assert.equal(res2.status, "FAILED");
  assert.equal(res2.quarantinedCount, 2);
  assert.equal(state.prices.length, 0);
});

test("5. Duplicate commodity rows inside the same ingestion batch do not create duplicate current records", async () => {
  const { repo, state } = createFakeRepo();
  const duplicateHtml = buildAmpisTableHtml([
    { name: "गोलभेंडा ठुलो (नेपाली)", unit: "kg", min: "50", max: "60", avg: "55" },
    { name: "गोलभेंडा ठुलो (नेपाली)", unit: "kg", min: "52", max: "62", avg: "57" },
  ]);

  const res = await ingestMarketHtml(repo, {
    marketSlug: "kalimati",
    sourceAdapter: "AMPIS_PORTAL",
    sourceSystem: "AMPIS",
    sourceDatasetIdentifier: "ampis:kalimati",
    storageKey: "ampis/kalimati/2026-12-04",
    rawPayload: duplicateHtml,
    fetchedAt: new Date("2026-12-04T04:15:00Z"),
    dateAd: "2026-12-04",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 19,
  });

  assert.equal(res.status, "SUCCESS");
  assert.equal(res.insertedCount, 1);
  assert.equal(res.quarantinedCount, 1);
  assert.equal(state.prices.filter((p) => p.isCurrent).length, 1);
  assert.equal(state.prices[0].representativePrice, "55.00");
});

test("6. Partial market failures report PARTIAL_FAILURE with non-zero exit code while preserving succeeded markets", async () => {
  const { repo, state } = createFakeRepo();
  const validHtml = buildAmpisTableHtml([
    { name: "गोलभेंडा ठुलो (नेपाली)", unit: "kg", min: "50", max: "60", avg: "55" },
  ]);

  const summary = await runMultiMarketIngestion({
    marketSlugs: ["kalimati", "pokhara"],
    repo,
    dateParts: {
      now: new Date("2026-12-04T04:15:00Z"),
      dateAdStr: "2026-12-04",
      bsYear: 2083,
      bsMonth: 8,
      bsDay: 19,
    },
    fetchMarketPayload: async (slug) => {
      if (slug === "pokhara") {
        throw new Error("AMPIS returned HTTP 503 (Service Unavailable)");
      }
      return {
        rawPayload: validHtml,
        sourceDatasetIdentifier: `ampis:${slug}`,
        storageKey: `ampis/${slug}/2026-12-04`,
      };
    },
  });

  assert.equal(summary.status, "PARTIAL_FAILURE");
  assert.equal(summary.exitCode, 1);
  assert.equal(summary.successfulMarkets.length, 1);
  assert.equal(summary.failedMarkets.length, 1);
  assert.equal(summary.failedMarkets[0].marketSlug, "pokhara");
  assert.equal(state.prices.length, 1);
  assert.equal(state.prices[0].marketId, 1);
});

test("7. Complete ingestion failure returns COMPLETE_FAILURE with non-zero exit code and preserves existing current prices", async () => {
  const existingPrice = {
    id: 10,
    marketId: 1,
    ampisCommodityId: 10,
    dateAd: "2026-12-04",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 19,
    minPrice: "48.00",
    maxPrice: "56.00",
    representativePrice: "52.00",
    priceMeasureType: "ARITHMETIC_MEAN" as const,
    canonicalUnit: "kg",
    sourceSystem: "AMPIS",
    sourceLabel: null,
    version: 1,
    isCurrent: true,
    sourceObservationId: 42,
    supersededById: null,
    supersededAt: null,
    supersededReason: null,
  };

  const { repo, state } = createFakeRepo({
    seedPrices: [existingPrice],
    seedObservations: [
      {
        id: 42,
        batchId: 1,
        marketId: 1,
        ampisCommodityId: 10,
        observedDateAd: "2026-12-04",
        observedPricePrimary: "52.00",
        sourceSystem: "AMPIS",
      },
    ],
  });

  const summary = await runMultiMarketIngestion({
    marketSlugs: ["kalimati", "pokhara"],
    repo,
    fetchMarketPayload: async () => {
      throw new Error("Network timeout");
    },
  });

  assert.equal(summary.status, "COMPLETE_FAILURE");
  assert.equal(summary.exitCode, 1);
  assert.equal(summary.successfulMarkets.length, 0);
  assert.equal(summary.failedMarkets.length, 2);
  // Existing valid price remains intact
  assert.equal(state.prices.length, 1);
  assert.equal(state.prices[0].isCurrent, true);
  assert.equal(state.prices[0].representativePrice, "52.00");
});

test("8. Safe retry behavior: idempotent on unchanged retry, versioned on updated prices, and atomic rollback on error", async () => {
  const { repo, state } = createFakeRepo();
  const initialHtml = buildAmpisTableHtml([
    { name: "गोलभेंडा ठुलो (नेपाली)", unit: "kg", min: "50", max: "60", avg: "55" },
  ]);
  const updatedHtml = buildAmpisTableHtml([
    { name: "गोलभेंडा ठुलो (नेपाली)", unit: "kg", min: "55", max: "65", avg: "60" },
  ]);

  const commonInput = {
    marketSlug: "kalimati",
    sourceAdapter: "AMPIS_PORTAL" as const,
    sourceSystem: "AMPIS",
    sourceDatasetIdentifier: "ampis:kalimati",
    storageKey: "ampis/kalimati/2026-12-04",
    dateAd: "2026-12-04",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 19,
  };

  // Run 1: initial insert
  const r1 = await ingestMarketHtml(repo, {
    ...commonInput,
    rawPayload: initialHtml,
    fetchedAt: new Date("2026-12-04T04:15:00Z"),
  });
  assert.equal(r1.insertedCount, 1);
  assert.equal(state.prices.length, 1);
  assert.equal(state.prices[0].version, 1);

  // Run 2: identical retry -> idempotent no-op
  const r2 = await ingestMarketHtml(repo, {
    ...commonInput,
    rawPayload: initialHtml,
    fetchedAt: new Date("2026-12-04T05:00:00Z"),
  });
  assert.equal(r2.unchangedCount, 1);
  assert.equal(r2.insertedCount, 0);
  assert.equal(r2.supersededCount, 0);
  assert.equal(state.prices.length, 1);

  // Run 3: updated price -> supersedes v1 and creates v2
  const r3 = await ingestMarketHtml(repo, {
    ...commonInput,
    rawPayload: updatedHtml,
    fetchedAt: new Date("2026-12-04T07:15:00Z"),
  });
  assert.equal(r3.supersededCount, 1);
  assert.equal(state.prices.length, 2);
  const v1 = state.prices.find((p) => p.version === 1)!;
  const v2 = state.prices.find((p) => p.version === 2)!;
  assert.equal(v1.isCurrent, false);
  assert.equal(v1.supersededById, v2.id);
  assert.equal(v2.isCurrent, true);
  assert.equal(v2.representativePrice, "60.00");

  // Run 4: mid-transaction failure rolls back completely without corrupting v2
  const { repo: failingRepo, state: failState } = createFakeRepo({
    failOnCanonicalInsertCall: 2,
  });
  const twoRowHtml = buildAmpisTableHtml([
    { name: "गोलभेंडा ठुलो (नेपाली)", unit: "kg", min: "50", max: "60", avg: "55" },
    { name: "केरा (झापाली)", unit: "dozen", min: "90", max: "110", avg: "100" },
  ]);
  await assert.rejects(
    () =>
      ingestMarketHtml(failingRepo, {
        ...commonInput,
        rawPayload: twoRowHtml,
        fetchedAt: new Date("2026-12-04T08:00:00Z"),
      }),
    /Simulated DB constraint\/write failure/
  );
  assert.equal(failState.prices.length, 0);
  assert.equal(failState.observations.length, 0);
});

test("9. Historical price preservation across daily ingestion runs", async () => {
  const historicalRow = {
    id: 5,
    marketId: 1,
    ampisCommodityId: 10,
    dateAd: "2026-12-03",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 18,
    minPrice: "40.00",
    maxPrice: "50.00",
    representativePrice: "45.00",
    priceMeasureType: "ARITHMETIC_MEAN" as const,
    canonicalUnit: "kg",
    sourceSystem: "AMPIS",
    sourceLabel: null,
    version: 1,
    isCurrent: true,
    sourceObservationId: 11,
    supersededById: null,
    supersededAt: null,
    supersededReason: null,
  };

  const { repo, state } = createFakeRepo({
    seedPrices: [historicalRow],
    seedObservations: [
      {
        id: 11,
        batchId: 2,
        marketId: 1,
        ampisCommodityId: 10,
        observedDateAd: "2026-12-03",
        observedPricePrimary: "45.00",
        sourceSystem: "AMPIS",
      },
    ],
  });

  const todayHtml = buildAmpisTableHtml([
    { name: "गोलभेंडा ठुलो (नेपाली)", unit: "kg", min: "50", max: "60", avg: "55" },
  ]);

  const res = await ingestMarketHtml(repo, {
    marketSlug: "kalimati",
    sourceAdapter: "AMPIS_PORTAL",
    sourceSystem: "AMPIS",
    sourceDatasetIdentifier: "ampis:kalimati",
    storageKey: "ampis/kalimati/2026-12-04",
    rawPayload: todayHtml,
    fetchedAt: new Date("2026-12-04T04:15:00Z"),
    dateAd: "2026-12-04",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 19,
  });

  assert.equal(res.status, "SUCCESS");
  assert.equal(state.prices.length, 2);

  const preservedYesterday = state.prices.find((p) => p.dateAd === "2026-12-03")!;
  assert.equal(preservedYesterday.isCurrent, true);
  assert.equal(preservedYesterday.representativePrice, "45.00");
  assert.equal(preservedYesterday.sourceObservationId, 11);

  const todayRow = state.prices.find((p) => p.dateAd === "2026-12-04")!;
  assert.equal(todayRow.isCurrent, true);
  assert.equal(todayRow.representativePrice, "55.00");
  assert.notEqual(todayRow.sourceObservationId, 11);
});

test("10. AMPIS parser edge cases: multi-category tables, derived midpoint, layout tables, and partial batch quarantine", async () => {
  const mixedHtml = `
    <html>
      <body>
        <table class="layout-nav"><tbody><tr><td>Navigation</td></tr></tbody></table>
        <table>
          <caption>फलफूल</caption>
          <tbody>
            <tr>
              <td class="views-field-field-market-rate-commodity">केरा (झापाली)</td>
              <td class="views-field-field-market-rate-unit">दर्जन</td>
              <td class="views-field-field-market-rate-minimum">रु. ८०</td>
              <td class="views-field-field-market-rate-maximum">रु. १००</td>
              <td class="views-field-views-conditional-field-1"></td>
            </tr>
          </tbody>
        </table>
        <table>
          <tbody>
            <tr>
              <td class="views-field-field-market-rate-commodity">गोलभेंडा ठुलो (नेपाली)</td>
              <td class="views-field-field-market-rate-unit">केजी</td>
              <td class="views-field-field-market-rate-minimum">५०</td>
              <td class="views-field-field-market-rate-maximum"></td>
              <td class="views-field-views-conditional-field-1">५५</td>
            </tr>
          </tbody>
        </table>
      </body>
    </html>
  `;

  const parsed = parseAmpisHtml(mixedHtml);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].categoryNe, "फलफूल");
  assert.equal(parsed[0].unit, "dozen");
  assert.equal(parsed[0].avgPrice, null);
  assert.equal(parsed[1].categoryNe, "तरकारी");
  assert.equal(parsed[1].unit, "kg");
  assert.equal(parsed[1].maxPrice, null);

  const { repo, state } = createFakeRepo();
  const res = await ingestMarketHtml(repo, {
    marketSlug: "kalimati",
    sourceAdapter: "AMPIS_PORTAL",
    sourceSystem: "AMPIS",
    sourceDatasetIdentifier: "ampis:kalimati",
    storageKey: "ampis/kalimati/2026-12-04",
    rawPayload: mixedHtml,
    fetchedAt: new Date("2026-12-04T04:15:00Z"),
    dateAd: "2026-12-04",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 19,
  });

  // First row derives MIDPOINT 90.00; second row (incomplete min/max pair) is quarantined
  assert.equal(res.status, "SUCCESS");
  assert.equal(res.insertedCount, 1);
  assert.equal(res.quarantinedCount, 1);
  assert.equal(state.batches.at(-1)?.status, "PARTIAL");
  assert.equal(state.prices[0].representativePrice, "90.00");
  assert.equal(state.prices[0].priceMeasureType, "MIDPOINT");
});

function loadFixture(name: string): string {
  return readFileSync(path.join(process.cwd(), "tests", "fixtures", name), "utf8");
}

test("11. Sanitized current AMPIS cols-8 multi-category fixture parses Nepali and standard prices accurately", async () => {
  const html = loadFixture("ampis-market-price-current.html");
  const { rows, diagnostics } = parseAmpisHtmlWithDiagnostics(html);

  assert.equal(diagnostics.detectedClassification, "DATA_ROWS_EXTRACTED");
  assert.equal(diagnostics.tableCount, 4); // 1 layout table + 3 data tables
  assert.equal(diagnostics.matchingCommodityFields, 3);
  assert.equal(rows.length, 3);

  assert.deepEqual(rows[0], {
    commodityNameNe: "गोलभेंडा ठुलो (नेपाली)",
    categoryNe: "तरकारी",
    unit: "kg",
    minPrice: 50,
    maxPrice: 60,
    avgPrice: 55,
  });
  assert.deepEqual(rows[1], {
    commodityNameNe: "केरा (झापाली)",
    categoryNe: "फलफूल",
    unit: "dozen",
    minPrice: 80,
    maxPrice: 100,
    avgPrice: 90,
  });
  assert.deepEqual(rows[2], {
    commodityNameNe: "सुकेको खुर्सानी",
    categoryNe: "मसला बाली",
    unit: "kg",
    minPrice: 500,
    maxPrice: 550,
    avgPrice: 531.67,
  });
});

test("12. Old AMPIS cols-5 structure and header-mapped Drupal table fallback both remain supported", async () => {
  const cols5AndHeaderHtml = `
    <html>
      <head><title>Agriculture Market Price Information System (AMPIS)</title></head>
      <body>
        <table class="cols-5">
          <caption>तरकारी</caption>
          <tbody>
            <tr>
              <td class="views-field views-field-field-market-rate-commodity">गोलभेंडा ठुलो (नेपाली)</td>
              <td class="views-field views-field-field-market-rate-unit">के.जी.</td>
              <td class="views-field views-field-field-market-rate-minimum">४०</td>
              <td class="views-field views-field-field-market-rate-maximum">५०</td>
              <td class="views-field views-field-views-conditional-field-1">४५</td>
            </tr>
          </tbody>
        </table>
        <table class="drupal-plain-table">
          <thead>
            <tr>
              <th>कृषि बजार</th>
              <th>कृषि उपज</th>
              <th>ईकाइ</th>
              <th>न्यूनतम</th>
              <th>अधिकतम</th>
              <th>औसत</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>पोखरा</td>
              <td>केरा (झापाली)</td>
              <td>दर्जन</td>
              <td>९०</td>
              <td>११०</td>
              <td>१००</td>
            </tr>
          </tbody>
        </table>
      </body>
    </html>
  `;

  const parsed = parseAmpisHtml(cols5AndHeaderHtml);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].categoryNe, "तरकारी");
  assert.equal(parsed[0].avgPrice, 45);
  assert.equal(parsed[1].categoryNe, "तरकारी"); // missing optional caption defaults safely
  assert.equal(parsed[1].commodityNameNe, "केरा (झापाली)");
  assert.equal(parsed[1].unit, "dozen");
  assert.equal(parsed[1].avgPrice, 100);
});

test("13. Sanitized empty AMPIS filter page returns zero rows, sets AMPIS_NO_DATA_FOR_FILTER, and preserves existing prices", async () => {
  const existingPrice = {
    id: 21,
    marketId: 1,
    ampisCommodityId: 10,
    dateAd: "2026-12-09",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 23,
    minPrice: "50.00",
    maxPrice: "60.00",
    representativePrice: "55.00",
    priceMeasureType: "ARITHMETIC_MEAN" as const,
    canonicalUnit: "kg",
    sourceSystem: "AMPIS",
    sourceLabel: null,
    version: 1,
    isCurrent: true,
    sourceObservationId: 77,
    supersededById: null,
    supersededAt: null,
    supersededReason: null,
  };

  const { repo, state } = createFakeRepo({ seedPrices: [existingPrice] });
  const emptyFixture = loadFixture("ampis-market-price-empty.html");
  const { rows, diagnostics } = parseAmpisHtmlWithDiagnostics(emptyFixture);

  assert.equal(rows.length, 0);
  assert.equal(diagnostics.detectedClassification, "AMPIS_NO_DATA_FOR_FILTER");
  assert.equal(diagnostics.hasExposedFilterForm, true);
  assert.equal(diagnostics.tableCount, 0);

  const reportedDiagnostics: string[] = [];
  const summary = await runMultiMarketIngestion({
    marketSlugs: ["kalimati"],
    repo,
    onZeroRowsExtracted: (report) => reportedDiagnostics.push(report),
    fetchMarketPayload: async () => ({
      rawPayload: emptyFixture,
      sourceDatasetIdentifier: "market-price-comparison:23:2083-8-24",
      storageKey: "ampis/kalimati/2026-12-10",
      diagnostics: {
        ampisMarketId: "23",
        requestedUrl: "https://ampis.gov.np/market-price-comparison?uid_entityreference_filter=23",
        httpStatus: 200,
        finalUrl: "https://ampis.gov.np/market-price-comparison?uid_entityreference_filter=23",
        contentType: "text/html; charset=UTF-8",
      },
    }),
  });

  assert.equal(summary.status, "COMPLETE_NO_DATA");
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.successfulMarkets.length, 0);
  assert.equal(summary.noDataMarkets.length, 1);
  assert.equal(summary.failedMarkets.length, 0);
  assert.equal(summary.noDataMarkets[0].extractedCount, 0);
  assert.equal(summary.noDataMarkets[0].classification, "AMPIS_NO_DATA_FOR_FILTER");
  assert.equal(state.batches.at(-1)?.status, "NO_DATA");
  assert.equal(reportedDiagnostics.length, 1);
  assert.match(reportedDiagnostics[0], /classification=AMPIS_NO_DATA_FOR_FILTER/);
  assert.equal(state.prices.length, 1);
  assert.equal(state.prices[0].isCurrent, true);
});

test("14. Rejects market-wise comparison cols-4 page, unrelated tables, access-denied HTML, and unexpected structure", async () => {
  const wiseHtml = loadFixture("ampis-market-wise-comparison.html");
  const wiseResult = parseAmpisHtmlWithDiagnostics(wiseHtml);
  assert.equal(wiseResult.rows.length, 0);
  assert.equal(wiseResult.diagnostics.detectedClassification, "MARKET_COMPARISON_PAGE");

  const accessDeniedHtml = `
    <html>
      <head><title>403 Forbidden - Attention Required</title></head>
      <body>
        <h1>Access Denied</h1>
        <p>Please verify you are human to continue.</p>
        <table><tbody><tr><td class="views-field-field-market-rate-commodity">Fake</td></tr></tbody></table>
      </body>
    </html>
  `;
  const deniedResult = parseAmpisHtmlWithDiagnostics(accessDeniedHtml);
  assert.equal(deniedResult.rows.length, 0);
  assert.equal(deniedResult.diagnostics.detectedClassification, "ACCESS_DENIED_OR_BOT");

  const unexpectedHtml = `
    <html>
      <head><title>Maintenance Notice</title></head>
      <body>
        <table>
          <thead><tr><th>Office</th><th>Phone</th><th>Email</th></tr></thead>
          <tbody><tr><td>Department</td><td>01-5555555</td><td>info@example.gov.np</td></tr></tbody>
        </table>
      </body>
    </html>
  `;
  const unexpectedResult = parseAmpisHtmlWithDiagnostics(unexpectedHtml);
  assert.equal(unexpectedResult.rows.length, 0);
  assert.equal(unexpectedResult.diagnostics.detectedClassification, "UNEXPECTED_STRUCTURE");
});

test("15. Missing min, max, or avg values never fabricate prices", async () => {
  const html = `
    <html>
      <body>
        <table class="cols-8">
          <tbody>
            <tr>
              <td class="views-field-field-market-rate-commodity">गोलभेंडा ठुलो (नेपाली)</td>
              <td class="views-field-field-market-rate-unit">के.जी.</td>
              <td class="views-field-field-market-rate-minimum"></td>
              <td class="views-field-field-market-rate-maximum">60</td>
              <td class="views-field views-field-views-conditional-field-1">-</td>
            </tr>
            <tr>
              <td class="views-field-field-market-rate-commodity">केरा (झापाली)</td>
              <td class="views-field-field-market-rate-unit">दर्जन</td>
              <td class="views-field-field-market-rate-minimum">N/A</td>
              <td class="views-field-field-market-rate-maximum">N/A</td>
              <td class="views-field-field-market-rate-average">95</td>
            </tr>
          </tbody>
        </table>
      </body>
    </html>
  `;

  const parsed = parseAmpisHtml(html);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].minPrice, null);
  assert.equal(parsed[0].maxPrice, 60);
  assert.equal(parsed[0].avgPrice, null);
  assert.equal(parsed[1].minPrice, null);
  assert.equal(parsed[1].maxPrice, null);
  assert.equal(parsed[1].avgPrice, 95);

  const { repo, state } = createFakeRepo();
  const res = await ingestMarketHtml(repo, {
    marketSlug: "kalimati",
    sourceAdapter: "AMPIS_PORTAL",
    sourceSystem: "AMPIS",
    sourceDatasetIdentifier: "ampis:kalimati",
    storageKey: "ampis/kalimati/2026-12-10",
    rawPayload: html,
    fetchedAt: new Date("2026-12-10T10:00:00Z"),
    dateAd: "2026-12-10",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 24,
  });

  // Row 0 is quarantined (missing min without max); row 1 is accepted with explicit avg=95
  assert.equal(res.status, "SUCCESS");
  assert.equal(res.quarantinedCount, 1);
  assert.equal(res.insertedCount, 1);
  assert.equal(state.prices[0].representativePrice, "95.00");
});

test("16. Zero-row diagnostic formatter reports all required metadata without leaking credentials or cookies", () => {
  const report = formatZeroRowsDiagnostics({
    marketSlug: "kohalpur",
    rawPayload:
      '<html><head><title>AMPIS Error</title></head><body><div>cookie=session123 authorization=Bearer secret_tok_999</div></body></html>',
    metadata: {
      ampisMarketId: "12",
      requestedUrl: "https://user:supersecret@ampis.gov.np/market-price-comparison?uid=12&token=secretValue",
      httpStatus: 200,
      finalUrl: "https://ampis.gov.np/login?auth=secretAuth",
      contentType: "text/html; charset=UTF-8",
    },
  });

  assert.match(report, /market=kohalpur ampisMarketId=12/);
  assert.match(report, /httpStatus=200 contentType=text\/html; charset=UTF-8/);
  assert.match(report, /title="AMPIS Error"/);
  assert.match(report, /tables=0 tbodyRows=0 matchingCommodityFields=0/);
  assert.doesNotMatch(report, /supersecret/);
  assert.doesNotMatch(report, /secretValue/);
  assert.doesNotMatch(report, /secretAuth/);
  assert.doesNotMatch(report, /session123/);
  assert.doesNotMatch(report, /secret_tok_999/);
  assert.equal(
    redactUrlSecrets("postgres://admin:mypassword@db.neon.tech/neondb"),
    "[REDACTED_CONNECTION_URL]"
  );
});

test("17. All markets SUCCESS returns exit code 0 and accurate summary metrics", async () => {
  const { repo } = createFakeRepo();
  const validFixture = loadFixture("ampis-market-price-current.html");

  const summary = await runMultiMarketIngestion({
    marketSlugs: ["kalimati", "pokhara"],
    repo,
    fetchMarketPayload: async (slug) => ({
      rawPayload: validFixture,
      sourceDatasetIdentifier: `ampis:${slug}`,
      storageKey: `ampis/${slug}/2026-12-10`,
      diagnostics: { ampisMarketId: slug === "kalimati" ? "23" : "10", httpStatus: 200 },
    }),
  });

  assert.equal(summary.status, "SUCCESS");
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.totalMarkets, 2);
  assert.equal(summary.successfulMarkets.length, 2);
  assert.equal(summary.noDataMarkets.length, 0);
  assert.equal(summary.failedMarkets.length, 0);
  assert.equal(summary.totalRowsExtracted, 6);
  assert.equal(summary.totalRecordsInserted, 4); // 2 known commodities x 2 markets
  assert.equal(summary.totalRecordsQuarantined, 2); // 1 unseeded commodity per market
  assert.equal(summary.coveragePercentage, 100);
});

test("18. SUCCESS combined with NO_DATA returns exit code 0 and separates no-data from failures", async () => {
  const { repo, state } = createFakeRepo();
  const validFixture = loadFixture("ampis-market-price-current.html");
  const emptyFixture = loadFixture("ampis-market-price-empty.html");

  const summary = await runMultiMarketIngestion({
    marketSlugs: ["kalimati", "pokhara"],
    repo,
    fetchMarketPayload: async (slug) => ({
      rawPayload: slug === "kalimati" ? validFixture : emptyFixture,
      sourceDatasetIdentifier: `ampis:${slug}`,
      storageKey: `ampis/${slug}/2026-12-10`,
      diagnostics: { ampisMarketId: slug === "kalimati" ? "23" : "10", httpStatus: 200 },
    }),
  });

  assert.equal(summary.status, "SUCCESS_WITH_NO_DATA");
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.totalMarkets, 2);
  assert.equal(summary.successfulMarkets.length, 1);
  assert.equal(summary.noDataMarkets.length, 1);
  assert.equal(summary.noDataMarkets[0].marketSlug, "pokhara");
  assert.equal(summary.failedMarkets.length, 0);
  assert.equal(summary.totalRowsExtracted, 3);
  assert.equal(summary.totalRecordsInserted, 2);
  assert.equal(summary.totalRecordsQuarantined, 1);
  assert.equal(summary.coveragePercentage, 50);

  // Pokhara NO_DATA must never create observations or prices
  assert.equal(state.observations.filter((o) => o.marketId === 2).length, 0);
  assert.equal(state.prices.filter((p) => p.marketId === 2).length, 0);
  assert.ok(state.batches.some((b) => b.status === "NO_DATA"));
});

test("19. All markets NO_DATA returns COMPLETE_NO_DATA with exit code 0 and 0% coverage", async () => {
  const { repo, state } = createFakeRepo();
  const emptyFixture = loadFixture("ampis-market-price-empty.html");

  const summary = await runMultiMarketIngestion({
    marketSlugs: ["kalimati", "pokhara"],
    repo,
    fetchMarketPayload: async (slug) => ({
      rawPayload: emptyFixture,
      sourceDatasetIdentifier: `ampis:${slug}`,
      storageKey: `ampis/${slug}/2026-12-10`,
      diagnostics: { httpStatus: 200 },
    }),
  });

  assert.equal(summary.status, "COMPLETE_NO_DATA");
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.successfulMarkets.length, 0);
  assert.equal(summary.noDataMarkets.length, 2);
  assert.equal(summary.failedMarkets.length, 0);
  assert.equal(summary.coveragePercentage, 0);
  assert.equal(state.prices.length, 0);
  assert.equal(state.batches.filter((b) => b.status === "NO_DATA").length, 2);
});

test("20. SUCCESS combined with genuine FAILED returns PARTIAL_FAILURE and exit code 1", async () => {
  const { repo } = createFakeRepo();
  const validFixture = loadFixture("ampis-market-price-current.html");

  const summary = await runMultiMarketIngestion({
    marketSlugs: ["kalimati", "pokhara"],
    repo,
    fetchMarketPayload: async (slug) => ({
      rawPayload: slug === "kalimati" ? validFixture : "<html><body>Broken page</body></html>",
      sourceDatasetIdentifier: `ampis:${slug}`,
      storageKey: `ampis/${slug}/2026-12-10`,
      diagnostics: { httpStatus: 200 },
    }),
  });

  assert.equal(summary.status, "PARTIAL_FAILURE");
  assert.equal(summary.exitCode, 1);
  assert.equal(summary.successfulMarkets.length, 1);
  assert.equal(summary.noDataMarkets.length, 0);
  assert.equal(summary.failedMarkets.length, 1);
});

test("21. NO_DATA combined with genuine FAILED returns exit code 1", async () => {
  const { repo } = createFakeRepo();
  const emptyFixture = loadFixture("ampis-market-price-empty.html");

  const summary = await runMultiMarketIngestion({
    marketSlugs: ["kalimati", "pokhara"],
    repo,
    fetchMarketPayload: async (slug) => {
      if (slug === "pokhara") {
        throw new Error("Connection reset by peer");
      }
      return {
        rawPayload: emptyFixture,
        sourceDatasetIdentifier: `ampis:${slug}`,
        storageKey: `ampis/${slug}/2026-12-10`,
        diagnostics: { httpStatus: 200 },
      };
    },
  });

  assert.equal(summary.status, "COMPLETE_FAILURE");
  assert.equal(summary.exitCode, 1);
  assert.equal(summary.successfulMarkets.length, 0);
  assert.equal(summary.noDataMarkets.length, 1);
  assert.equal(summary.failedMarkets.length, 1);
  assert.equal(summary.failedMarkets[0].marketSlug, "pokhara");
});

test("22. Access-denied response and non-200 HTTP status classify as FAILED, never NO_DATA", async () => {
  const { repo, state } = createFakeRepo();
  const accessDeniedWithForm = `
    <html>
      <head><title>403 Forbidden - Attention Required</title></head>
      <body>
        <h1>Access Denied</h1>
        <form id="views-exposed-form-bajar-price-list-page-1" action="/market-price-comparison"></form>
      </body>
    </html>
  `;
  const emptyFixture = loadFixture("ampis-market-price-empty.html");

  const summary = await runMultiMarketIngestion({
    marketSlugs: ["kalimati", "pokhara"],
    repo,
    fetchMarketPayload: async (slug) => ({
      rawPayload: slug === "kalimati" ? accessDeniedWithForm : emptyFixture,
      sourceDatasetIdentifier: `ampis:${slug}`,
      storageKey: `ampis/${slug}/2026-12-10`,
      // pokhara simulates HTTP 403 even with filter HTML
      diagnostics: { httpStatus: slug === "kalimati" ? 200 : 403 },
    }),
  });

  assert.equal(summary.exitCode, 1);
  assert.equal(summary.noDataMarkets.length, 0);
  assert.equal(summary.failedMarkets.length, 2);
  assert.equal(state.batches.every((b) => b.status === "FAILED"), true);
});

test("23. Unexpected HTML structure and broken view tables classify as FAILED, never NO_DATA", async () => {
  const { repo } = createFakeRepo();
  const brokenTableHtml = `
    <html>
      <head><title>Agriculture Market Price Information System (AMPIS)</title></head>
      <body>
        <form id="views-exposed-form-bajar-price-list-page-1" action="/market-price-comparison"></form>
        <div class="view-content">
          <table class="cols-8">
            <tbody>
              <tr><td class="changed-class">टमाटर</td><td class="changed-price">50</td></tr>
            </tbody>
          </table>
        </div>
      </body>
    </html>
  `;
  const randomHtml = "<html><head><title>Home</title></head><body><p>Welcome</p></body></html>";

  const summary = await runMultiMarketIngestion({
    marketSlugs: ["kalimati", "pokhara"],
    repo,
    fetchMarketPayload: async (slug) => ({
      rawPayload: slug === "kalimati" ? brokenTableHtml : randomHtml,
      sourceDatasetIdentifier: `ampis:${slug}`,
      storageKey: `ampis/${slug}/2026-12-10`,
      diagnostics: { httpStatus: 200 },
    }),
  });

  assert.equal(summary.exitCode, 1);
  assert.equal(summary.noDataMarkets.length, 0);
  assert.equal(summary.failedMarkets.length, 2);
  assert.equal(summary.failedMarkets[0].classification, "UNEXPECTED_STRUCTURE");
  assert.equal(summary.failedMarkets[1].classification, "UNEXPECTED_STRUCTURE");
});

test("24. Existing current and same-day prices remain untouched when a market returns NO_DATA", async () => {
  const todayExistingPrice = {
    id: 30,
    marketId: 1,
    ampisCommodityId: 10,
    dateAd: "2026-12-10",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 24,
    minPrice: "50.00",
    maxPrice: "60.00",
    representativePrice: "55.00",
    priceMeasureType: "ARITHMETIC_MEAN" as const,
    canonicalUnit: "kg",
    sourceSystem: "AMPIS",
    sourceLabel: null,
    version: 1,
    isCurrent: true,
    sourceObservationId: 90,
    supersededById: null,
    supersededAt: null,
    supersededReason: null,
  };

  const { repo, state } = createFakeRepo({
    seedPrices: [todayExistingPrice],
    seedObservations: [
      {
        id: 90,
        batchId: 5,
        marketId: 1,
        ampisCommodityId: 10,
        observedDateAd: "2026-12-10",
        observedPricePrimary: "55.00",
        sourceSystem: "AMPIS",
      },
    ],
  });

  const emptyFixture = loadFixture("ampis-market-price-empty.html");
  const res = await ingestMarketHtml(repo, {
    marketSlug: "kalimati",
    sourceAdapter: "AMPIS_PORTAL",
    sourceSystem: "AMPIS",
    sourceDatasetIdentifier: "ampis:kalimati:2083-8-24",
    storageKey: "ampis/kalimati/2026-12-10",
    rawPayload: emptyFixture,
    fetchedAt: new Date("2026-12-10T10:00:00Z"),
    dateAd: "2026-12-10",
    bsYear: 2083,
    bsMonth: 8,
    bsDay: 24,
    diagnostics: { httpStatus: 200 },
  });

  assert.equal(res.status, "NO_DATA");
  assert.equal(state.prices.length, 1);
  assert.equal(state.prices[0].isCurrent, true);
  assert.equal(state.prices[0].supersededById, null);
  assert.equal(state.prices[0].representativePrice, "55.00");
  assert.equal(state.observations.length, 1);
});
