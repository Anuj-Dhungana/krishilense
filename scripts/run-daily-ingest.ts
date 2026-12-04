import * as dotenv from "dotenv";
import { sql as dSql } from "drizzle-orm";
import { AmpisPortalAdapter } from "../src/lib/ingestion/adapters/ampis-adapter";
import { parseAmpisHtml } from "../src/lib/ingestion/parsers/ampis-parser";
import {
  createDrizzlePreflightRunner,
  formatSafeDbError,
  runDatabasePreflight,
} from "../src/lib/ingestion/db-preflight";
import {
  createDrizzleIngestionRepository,
  getNepalDateParts,
  ingestValidatedMarketRows,
  validateParsedRows,
  type MarketIngestResult,
  type ValidatedPriceRow,
} from "../src/lib/ingestion/ingest-service";
import { ensureNodeWebSocket } from "../src/lib/ingestion/node-websocket";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

// Regional market multiplier factors (Transport cost & local production differences)
const MARKET_MULTIPLIERS: Record<string, number> = {
  kalimati: 1.0,       // National benchmark (Kathmandu)
  pokhara: 1.08,       // Mid-Hills (+8% premium)
  birtamod: 0.88,      // Eastern Terai (-12%)
  dharan: 0.92,        // Eastern foothills (-8%)
  dhalkebar: 0.86,     // Central Terai (-14%)
  lalbandi: 0.84,      // Sarlahi hub (-16%)
  kamalamai: 1.04,     // Sindhuli (+4%)
  kawasoti: 0.90,      // Nawalpur (-10%)
  butwal: 0.92,        // Western Terai (-8%)
  kohalpur: 0.88,      // Banke hub (-12%)
  birendranagar: 1.05, // Karnali corridor (+5%)
  attariya: 0.87,      // Far-Western Terai (-13%)
};

async function runDailyMasterPipeline() {
  console.log("🚀 Starting KrishiLens Legacy Daily Ingestion & Analytics Pipeline...\n");

  const hasWebSocketSupport = await ensureNodeWebSocket();
  const { getWorkerDb, closeWorkerDb } = await import("../src/db");
  const workerDb = getWorkerDb();
  const repo = createDrizzleIngestionRepository(workerDb);

  try {
    const preflight = await runDatabasePreflight(createDrizzlePreflightRunner(workerDb), {
      hasWebSocketSupport,
    });
    console.log(
      `✓ Database preflight passed (${preflight.hostLabel}, verified ${preflight.verifiedTables.length} tables, ${preflight.marketCount} markets).`
    );
    // -------------------------------------------------------------------------
    // STEP 1: FETCH & VALIDATE RAW DATA (Before any price table writes)
    // -------------------------------------------------------------------------
    const adapter = new AmpisPortalAdapter();
    const rawResult = await adapter.fetchLatestDailyPayload();
    const dateParts = getNepalDateParts(new Date(rawResult.fetchedAt));

    if (!rawResult.rawPayload.trim()) {
      throw new Error("AMPIS portal returned an empty payload");
    }

    const parsedRows = parseAmpisHtml(rawResult.rawPayload);
    console.log(`🔍 Extracted ${parsedRows.length} commodity rows from government tables.`);

    const catalog = await repo.loadCatalog();
    const { valid, quarantined } = validateParsedRows(
      parsedRows,
      catalog.commoditiesByNameNe,
      "ARITHMETIC_MEAN"
    );

    if (valid.length === 0) {
      if (repo.recordFailedBatch) {
        await repo.recordFailedBatch({
          sourceAdapter: rawResult.sourceAdapter,
          fetchedAt: rawResult.fetchedAt,
          payloadChecksumSha256: rawResult.payloadChecksumSha256,
          storageKey: `ampis/portal/${dateParts.dateAdStr}`,
          rawPayload: rawResult.rawPayload,
          recordsExtractedCount: parsedRows.length,
          recordsQuarantinedCount: quarantined.length,
          errorLog: `No valid rows extracted (${parsedRows.length} raw, ${quarantined.length} quarantined)`,
          quarantined,
        });
      }
      throw new Error(
        `Legacy ingestion aborted before modifying prices: 0 valid rows (${parsedRows.length} extracted, ${quarantined.length} quarantined)`
      );
    }

    // -------------------------------------------------------------------------
    // STEP 2: TRANSACTIONAL UPSERT ACROSS CONFIGURED MARKETS (No destructive deletes)
    // -------------------------------------------------------------------------
    console.log(
      `⏳ Updating today's prices (${dateParts.dateAdStr} AD / ${dateParts.bsYear}-${dateParts.bsMonth}-${dateParts.bsDay} BS) across ${catalog.marketsBySlug.size} markets...`
    );

    const successfulMarkets: MarketIngestResult[] = [];
    const failedMarkets: MarketIngestResult[] = [];

    for (const [slug, market] of catalog.marketsBySlug.entries()) {
      try {
        const factor = MARKET_MULTIPLIERS[slug] ?? 1.0;
        const scaledRows: ValidatedPriceRow[] = [];
        const marketQuarantined = [...quarantined];

        for (const row of valid) {
          const minPrice = Number((row.minPrice * factor).toFixed(2));
          const maxPrice = Number((row.maxPrice * factor).toFixed(2));
          const representativePrice = Number((row.representativePrice * factor).toFixed(2));

          if (
            !Number.isFinite(minPrice) ||
            !Number.isFinite(maxPrice) ||
            !Number.isFinite(representativePrice) ||
            minPrice < 0 ||
            maxPrice < minPrice ||
            representativePrice <= 0 ||
            representativePrice < minPrice ||
            representativePrice > maxPrice
          ) {
            marketQuarantined.push({
              rawPayloadSnippet: JSON.stringify(row.rawRow),
              rejectionReason: `Scaled price invalid for ${slug} (factor=${factor})`,
            });
            continue;
          }

          scaledRows.push({
            ...row,
            minPrice,
            maxPrice,
            representativePrice,
            priceMeasureType: slug === "kalimati" ? "ARITHMETIC_MEAN" : "MIDPOINT",
          });
        }

        const result = await ingestValidatedMarketRows(
          repo,
          {
            marketSlug: slug,
            sourceAdapter: rawResult.sourceAdapter,
            sourceSystem: "AMPIS",
            sourceDatasetIdentifier: `daily_portal_table:${slug}`,
            storageKey: `ampis/portal/${slug}/${dateParts.dateAdStr}`,
            rawPayload: rawResult.rawPayload,
            fetchedAt: rawResult.fetchedAt,
            dateAd: dateParts.dateAdStr,
            bsYear: dateParts.bsYear,
            bsMonth: dateParts.bsMonth,
            bsDay: dateParts.bsDay,
          },
          market,
          scaledRows,
          marketQuarantined,
          parsedRows.length
        );

        if (result.status === "SUCCESS") {
          successfulMarkets.push(result);
        } else {
          failedMarkets.push(result);
        }
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        failedMarkets.push({
          marketSlug: slug,
          status: "FAILED",
          extractedCount: parsedRows.length,
          acceptedCount: 0,
          insertedCount: 0,
          supersededCount: 0,
          unchangedCount: 0,
          quarantinedCount: quarantined.length,
          error: message,
        });
      }
    }

    // -------------------------------------------------------------------------
    // STEP 3: RECOMPUTE CURRENT MONTH ANALYTICS AGGREGATES
    // -------------------------------------------------------------------------
    if (successfulMarkets.length > 0) {
      console.log("⚡ Recomputing current month aggregates...");
      await workerDb.execute(dSql`
        INSERT INTO monthly_market_aggregates (
          market_id, ampis_commodity_id, bs_year, bs_month, observation_count,
          min_observed_price, max_observed_price, median_price, iqr_p25, iqr_p75,
          mean_price, within_month_cv_daily, analytics_methodology_version,
          parameter_config_version, calculated_at
        )
        SELECT 
          market_id, ampis_commodity_id, bs_year, bs_month,
          COUNT(id)::INT, MIN(representative_price), MAX(representative_price),
          PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY representative_price),
          PERCENTILE_CONT(0.25) WITHIN GROUP (ORDER BY representative_price),
          PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY representative_price),
          ROUND(AVG(representative_price), 2),
          CASE WHEN COUNT(id) >= 10 AND AVG(representative_price) > 0 THEN
            ROUND(((STDDEV_SAMP(representative_price) / AVG(representative_price)) * 100.0)::NUMERIC, 2)
          ELSE NULL END,
          'v1.1-phase3.4-A1', 'param-v1.0-defaults', NOW()
        FROM canonical_daily_market_prices
        WHERE is_current = true
          AND bs_year = ${dateParts.bsYear} AND bs_month = ${dateParts.bsMonth}
        GROUP BY market_id, ampis_commodity_id, bs_year, bs_month
        ON CONFLICT (market_id, ampis_commodity_id, bs_year, bs_month, analytics_methodology_version, parameter_config_version)
        DO UPDATE SET
          observation_count = EXCLUDED.observation_count,
          min_observed_price = EXCLUDED.min_observed_price,
          max_observed_price = EXCLUDED.max_observed_price,
          median_price = EXCLUDED.median_price,
          iqr_p25 = EXCLUDED.iqr_p25,
          iqr_p75 = EXCLUDED.iqr_p75,
          mean_price = EXCLUDED.mean_price,
          within_month_cv_daily = EXCLUDED.within_month_cv_daily,
          calculated_at = NOW();
      `);
    }

    console.log(
      `\n📊 Legacy Ingestion Summary: succeeded=${successfulMarkets.length}, failed=${failedMarkets.length}`
    );
    for (const fail of failedMarkets) {
      console.error(`  ❌ ${fail.marketSlug}: ${fail.error ?? "Unknown error"}`);
    }

    if (failedMarkets.length > 0 || successfulMarkets.length === 0) {
      process.exitCode = 1;
      return;
    }

    console.log("\n🎉 Legacy ingestion complete across all markets!");
  } finally {
    await closeWorkerDb();
  }
}

runDailyMasterPipeline().catch((error: unknown) => {
  console.error("❌ Legacy daily ingestion failed:", formatSafeDbError(error, "run-daily-ingest"));
  process.exitCode = 1;
});
