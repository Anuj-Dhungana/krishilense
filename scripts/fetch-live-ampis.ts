import * as dotenv from "dotenv";
import {
  createDrizzlePreflightRunner,
  formatSafeDbError,
  runDatabasePreflight,
} from "../src/lib/ingestion/db-preflight";
import {
  createDrizzleIngestionRepository,
  formatZeroRowsDiagnostics,
  getNepalDateParts,
  redactUrlSecrets,
  runMultiMarketIngestion,
  type FetchDiagnosticMetadata,
} from "../src/lib/ingestion/ingest-service";
import { ensureNodeWebSocket } from "../src/lib/ingestion/node-websocket";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

const AMPIS_MARKET_IDS: Record<string, string> = {
  kalimati: "23",
  birtamod: "5",
  dharan: "6",
  dhalkebar: "7",
  kamalamai: "8",
  kawasoti: "9",
  pokhara: "10",
  butwal: "11",
  kohalpur: "12",
  birendranagar: "13",
  attariya: "14",
  lalbandi: "15",
};

// AMPIS uses entity IDs for BS months rather than month numbers.
const AMPIS_MONTH_IDS: Record<number, number> = {
  1: 33,
  2: 34,
  3: 35,
  4: 36,
  5: 37,
  6: 38,
  7: 39,
  8: 40,
  9: 41,
  10: 42,
  11: 43,
  12: 44,
};

// AMPIS year entity IDs change when a new BS year is added.
const AMPIS_YEAR_IDS: Record<number, number> = {
  2080: 16,
  2081: 446538,
  2082: 894719,
  2083: 1614822,
};

function resolveTargetMarketSlugs(argv: string[]): string[] {
  const marketArg = argv.find((arg) => arg.startsWith("--market="));
  if (!marketArg) {
    return Object.keys(AMPIS_MARKET_IDS);
  }
  const requestedSlug = marketArg.slice("--market=".length).trim().toLowerCase();
  if (!requestedSlug || !AMPIS_MARKET_IDS[requestedSlug]) {
    throw new Error(
      `Unsupported --market argument "${requestedSlug}". Valid markets: ${Object.keys(AMPIS_MARKET_IDS).join(", ")}`
    );
  }
  return [requestedSlug];
}

async function fetchLiveMarketHtml(
  marketSlug: string,
  ampisId: string,
  bsYear: number,
  bsMonth: number,
  bsDay: number
): Promise<{
  html: string;
  sourceDatasetIdentifier: string;
  diagnostics: FetchDiagnosticMetadata;
}> {
  const yearId = AMPIS_YEAR_IDS[bsYear];
  const monthId = AMPIS_MONTH_IDS[bsMonth];
  if (!yearId || !monthId) {
    throw new Error(`AMPIS date filter is not configured for BS ${bsYear}-${bsMonth}-${bsDay}`);
  }

  const params = new URLSearchParams({
    uid_entityreference_filter: ampisId,
    field_market_rate_year_target_id_entityreference_filter: String(yearId),
    field_market_rate_month_target_id: String(monthId),
    field_market_rate_day_target_id: String(bsDay),
    field_commodity_category_target_id_entityreference_filter: "All",
    field_market_rate_commodity_target_id_entityreference_filter: "All",
  });
  const targetUrl = `https://ampis.gov.np/market-price-comparison?${params.toString()}`;

  const response = await fetch(targetUrl, {
    method: "GET",
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
    signal: AbortSignal.timeout(25000),
  });

  const diagnostics: FetchDiagnosticMetadata = {
    ampisMarketId: ampisId,
    requestedUrl: redactUrlSecrets(targetUrl),
    httpStatus: response.status,
    finalUrl: redactUrlSecrets(response.url || targetUrl),
    contentType: response.headers.get("content-type"),
  };

  const html = await response.text().catch(() => "");

  if (!response.ok) {
    console.warn(
      formatZeroRowsDiagnostics({
        marketSlug,
        rawPayload: html,
        metadata: diagnostics,
      })
    );
    throw new Error(`AMPIS returned HTTP ${response.status} (${response.statusText}) for market ID ${ampisId}`);
  }

  if (!html.trim()) {
    console.warn(
      formatZeroRowsDiagnostics({
        marketSlug,
        rawPayload: "",
        metadata: diagnostics,
      })
    );
    throw new Error(`AMPIS returned an empty HTML response for market ID ${ampisId}`);
  }

  return {
    html,
    sourceDatasetIdentifier: `market-price-comparison:${ampisId}:${bsYear}-${bsMonth}-${bsDay}`,
    diagnostics,
  };
}

async function runAmpisIngestion() {
  console.log("🚀 Starting AMPIS live market ingestion...\n");

  const hasWebSocketSupport = await ensureNodeWebSocket();
  const { getWorkerDb, closeWorkerDb } = await import("../src/db");
  const workerDb = getWorkerDb();

  try {
    const preflight = await runDatabasePreflight(createDrizzlePreflightRunner(workerDb), {
      hasWebSocketSupport,
    });
    console.log(
      `✓ Database preflight passed (${preflight.hostLabel}, verified ${preflight.verifiedTables.length} tables, ${preflight.marketCount} markets).`
    );

    const repo = createDrizzleIngestionRepository(workerDb);
    const dateParts = getNepalDateParts();
    const targetSlugs = resolveTargetMarketSlugs(process.argv.slice(2));

    const summary = await runMultiMarketIngestion({
      marketSlugs: targetSlugs,
      dateParts,
      repo,
      sourceAdapter: "AMPIS_PORTAL",
      sourceSystem: "AMPIS",
      onZeroRowsExtracted: (report) => {
        console.warn(report);
      },
      fetchMarketPayload: async (slug) => {
        const ampisId = AMPIS_MARKET_IDS[slug];
        if (!ampisId) {
          throw new Error(`Missing AMPIS market ID mapping for ${slug}`);
        }
        console.log(
          `🌐 Fetching live rates from AMPIS for ${slug.toUpperCase()} (ID: ${ampisId}, BS ${dateParts.bsYear}-${dateParts.bsMonth}-${dateParts.bsDay})...`
        );
        const { html, sourceDatasetIdentifier, diagnostics } = await fetchLiveMarketHtml(
          slug,
          ampisId,
          dateParts.bsYear,
          dateParts.bsMonth,
          dateParts.bsDay
        );
        return {
          rawPayload: html,
          sourceDatasetIdentifier,
          storageKey: `ampis/${slug}/${dateParts.dateAdStr}`,
          diagnostics,
        };
      },
    });

    console.log("\n📊 AMPIS Ingestion Summary:");
    console.log(`  Status: ${summary.status}`);
    console.log(`  Total markets: ${summary.totalMarkets}`);
    console.log(`  Successful markets: ${summary.successfulMarkets.length}/${summary.totalMarkets}`);
    console.log(`  No-data markets: ${summary.noDataMarkets.length}/${summary.totalMarkets}`);
    console.log(`  Failed markets: ${summary.failedMarkets.length}/${summary.totalMarkets}`);
    console.log(`  Coverage percentage: ${summary.coveragePercentage.toFixed(1)}%`);
    console.log(`  Total rows extracted: ${summary.totalRowsExtracted}`);
    console.log(`  Total records inserted: ${summary.totalRecordsInserted}`);
    console.log(`  Total records quarantined: ${summary.totalRecordsQuarantined}`);

    for (const ok of summary.successfulMarkets) {
      console.log(
        `  ✓ ${ok.marketSlug} [SUCCESS]: batch #${ok.batchId}, extracted=${ok.extractedCount}, inserted=${ok.insertedCount}, superseded=${ok.supersededCount}, unchanged=${ok.unchangedCount}, quarantined=${ok.quarantinedCount}`
      );
    }

    for (const noData of summary.noDataMarkets) {
      console.warn(
        `  ⚠ ${noData.marketSlug} [NO_DATA]: batch #${noData.batchId ?? "none"}, reason=${noData.error ?? "No published AMPIS data"}`
      );
    }

    for (const fail of summary.failedMarkets) {
      console.error(
        `  ❌ ${fail.marketSlug} [FAILED]: ${fail.error ?? "Unknown error"}`
      );
    }

    if (summary.exitCode !== 0) {
      process.exitCode = summary.exitCode;
      console.error(`\n❌ AMPIS ingestion finished with ${summary.status} (exit code 1).`);
      return;
    }

    if (summary.noDataMarkets.length > 0) {
      console.log(
        `\n✓ AMPIS ingestion complete (${summary.status}): ${summary.successfulMarkets.length} succeeded, ${summary.noDataMarkets.length} no-data, 0 failed (exit code 0).`
      );
      return;
    }

    console.log("\n🎉 AMPIS ingestion complete. All markets succeeded with verified source provenance.");
  } finally {
    await closeWorkerDb();
  }
}

runAmpisIngestion().catch((error: unknown) => {
  console.error("❌ Fatal AMPIS ingestion error:", formatSafeDbError(error, "fetch-live-ampis"));
  process.exitCode = 1;
});
