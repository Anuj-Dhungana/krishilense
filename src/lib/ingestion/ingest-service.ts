import { createHash } from "crypto";
import { and, eq } from "drizzle-orm";
import NepaliDate from "nepali-date-converter";
import type { PgTransaction } from "drizzle-orm/pg-core";
import * as schema from "../../db/schema";
import {
  parseAmpisHtmlWithDiagnostics,
  type AmpisHtmlClassification,
  type ParsedCommodityRow,
} from "./parsers/ampis-parser";
import { normalizeUnit } from "./sanitizer";
import { formatSafeDbError, redactSensitiveText } from "./db-preflight";

export type PriceMeasureType =
  | "MIDPOINT"
  | "ARITHMETIC_MEAN"
  | "SINGLE_TRANSACTION"
  | "MEDIAN"
  | "MODAL";

export interface CatalogCommodity {
  id: number;
  code: string;
  nameNe: string;
  canonicalUnit: string;
}

export interface CatalogMarket {
  id: number;
  publicSlug: string;
  nameNe: string;
}

export interface ActivePriceRecord {
  id: number;
  marketId: number;
  ampisCommodityId: number;
  dateAd: string;
  minPrice: string;
  maxPrice: string;
  representativePrice: string;
  priceMeasureType: PriceMeasureType;
  canonicalUnit: string;
  sourceSystem: string;
  sourceLabel: string | null;
  version: number;
  isCurrent: boolean;
  sourceObservationId: number;
}

export interface ValidatedPriceRow {
  commodity: CatalogCommodity;
  minPrice: number;
  maxPrice: number;
  representativePrice: number;
  unit: string;
  priceMeasureType: PriceMeasureType;
  rawRow: ParsedCommodityRow;
}

export interface QuarantinedRowInput {
  rawPayloadSnippet: string;
  rejectionReason: string;
}

export interface FetchDiagnosticMetadata {
  ampisMarketId?: string;
  requestedUrl?: string;
  httpStatus?: number;
  finalUrl?: string;
  contentType?: string | null;
}

export interface MarketIngestInput {
  marketSlug: string;
  sourceAdapter: "AMPIS_PORTAL" | "KALIMATI_PORTAL" | "OPEN_DATA_NEPAL_CSV";
  sourceSystem: string;
  sourceDatasetIdentifier: string;
  storageKey: string;
  rawPayload: string;
  fetchedAt: Date;
  dateAd: string;
  bsYear: number;
  bsMonth: number;
  bsDay: number;
  priceMeasureType?: PriceMeasureType;
  parsedRows?: ParsedCommodityRow[];
  diagnostics?: FetchDiagnosticMetadata;
}

export interface MarketIngestResult {
  marketSlug: string;
  status: "SUCCESS" | "NO_DATA" | "FAILED";
  classification?: AmpisHtmlClassification;
  batchId?: number;
  extractedCount: number;
  acceptedCount: number;
  insertedCount: number;
  supersededCount: number;
  unchangedCount: number;
  quarantinedCount: number;
  error?: string;
  diagnosticReport?: string;
}

const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "secret",
  "password",
  "passwd",
  "pwd",
  "auth",
  "authorization",
  "key",
  "apikey",
  "api_key",
  "cookie",
  "session",
  "signature",
  "sig",
]);

export function redactUrlSecrets(rawUrl?: string): string {
  if (!rawUrl) return "N/A";
  const redactedText = redactSensitiveText(rawUrl.trim());
  if (redactedText.includes("[REDACTED_CONNECTION_URL]")) {
    return redactedText;
  }

  try {
    const parsed = new URL(redactedText);
    if (parsed.username) parsed.username = "[REDACTED]";
    if (parsed.password) parsed.password = "[REDACTED]";
    for (const key of parsed.searchParams.keys()) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, "[REDACTED]");
      }
    }
    return parsed.toString();
  } catch {
    return redactedText;
  }
}

export function formatZeroRowsDiagnostics(params: {
  marketSlug: string;
  rawPayload: string;
  metadata?: FetchDiagnosticMetadata;
  outcome?: "NO_DATA" | "FAILED";
}): string {
  const { diagnostics } = parseAmpisHtmlWithDiagnostics(params.rawPayload);
  const meta = params.metadata;
  const label =
    params.outcome === "NO_DATA" ||
    diagnostics.detectedClassification === "AMPIS_NO_DATA_FOR_FILTER"
      ? "AMPIS NO-DATA DIAGNOSTICS"
      : "AMPIS ZERO-ROW DIAGNOSTICS";
  const lines = [
    `[${label}] market=${params.marketSlug} ampisMarketId=${meta?.ampisMarketId ?? "unknown"}`,
    `  requestedUrl=${redactUrlSecrets(meta?.requestedUrl)}`,
    `  httpStatus=${meta?.httpStatus ?? "unknown"} contentType=${redactSensitiveText(meta?.contentType ?? "unknown")} htmlLength=${params.rawPayload.length}`,
    `  finalUrl=${redactUrlSecrets(meta?.finalUrl)}`,
    `  title=${JSON.stringify(diagnostics.title)} classification=${diagnostics.detectedClassification}`,
    `  tables=${diagnostics.tableCount} tbodyRows=${diagnostics.tbodyRowCount} matchingCommodityFields=${diagnostics.matchingCommodityFields} exposedFilterForm=${diagnostics.hasExposedFilterForm}`,
  ];
  if (diagnostics.viewEmptyMessage) {
    lines.push(`  viewEmpty=${JSON.stringify(redactSensitiveText(diagnostics.viewEmptyMessage))}`);
  }
  lines.push(`  htmlExcerpt=${JSON.stringify(diagnostics.htmlExcerpt)}`);
  return lines.join("\n");
}

export interface MultiMarketIngestSummary {
  status:
    | "SUCCESS"
    | "SUCCESS_WITH_NO_DATA"
    | "COMPLETE_NO_DATA"
    | "PARTIAL_FAILURE"
    | "COMPLETE_FAILURE";
  exitCode: 0 | 1;
  totalMarkets: number;
  successfulMarkets: MarketIngestResult[];
  noDataMarkets: MarketIngestResult[];
  failedMarkets: MarketIngestResult[];
  totalRowsExtracted: number;
  totalRecordsInserted: number;
  totalRecordsQuarantined: number;
  coveragePercentage: number;
}

export interface IngestionTx {
  createBatch(input: {
    sourceAdapter: string;
    fetchedAt: Date;
    payloadChecksumSha256: string;
    storageKey: string;
    rawPayload: string;
    status: string;
    recordsExtractedCount: number;
    recordsAcceptedCount: number;
    recordsQuarantinedCount: number;
    errorLog?: string | null;
  }): Promise<{ id: number }>;

  updateBatchCounts(
    batchId: number,
    counts: {
      status: string;
      recordsAcceptedCount: number;
      recordsQuarantinedCount: number;
      errorLog?: string | null;
    }
  ): Promise<void>;

  insertQuarantined(
    batchId: number,
    rows: QuarantinedRowInput[]
  ): Promise<void>;

  insertSourceObservation(input: {
    batchId: number;
    marketId: number;
    ampisCommodityId: number;
    sourceSystem: string;
    sourceDatasetIdentifier: string;
    observedDateAd: string;
    observedAtTimestamp: Date;
    observedPricePrimary: string;
    observedPriceMin: string;
    observedPriceMax: string;
    priceMeasureType: PriceMeasureType;
    sourceUnit: string;
  }): Promise<{ id: number }>;

  findCurrentCanonicalPrice(
    marketId: number,
    ampisCommodityId: number,
    dateAd: string
  ): Promise<ActivePriceRecord | null>;

  supersedeCanonicalPrice(
    existingId: number,
    supersededAt: Date,
    reason: string
  ): Promise<void>;

  insertCanonicalPrice(input: {
    marketId: number;
    ampisCommodityId: number;
    dateAd: string;
    bsYear: number;
    bsMonth: number;
    bsDay: number;
    minPrice: string;
    maxPrice: string;
    representativePrice: string;
    priceMeasureType: PriceMeasureType;
    canonicalUnit: string;
    sourceSystem: string;
    sourceLabel: string | null;
    version: number;
    isCurrent: boolean;
    sourceObservationId: number;
  }): Promise<{ id: number }>;

  linkSupersededBy(existingId: number, supersededById: number): Promise<void>;
}

export interface IngestionRepository {
  loadCatalog(): Promise<{
    marketsBySlug: Map<string, CatalogMarket>;
    commoditiesByNameNe: Map<string, CatalogCommodity>;
  }>;
  runInTransaction<T>(fn: (tx: IngestionTx) => Promise<T>): Promise<T>;
  recordFailedBatch?(input: {
    status?: "FAILED" | "NO_DATA";
    sourceAdapter: string;
    fetchedAt: Date;
    payloadChecksumSha256: string;
    storageKey: string;
    rawPayload: string;
    recordsExtractedCount: number;
    recordsQuarantinedCount: number;
    errorLog: string;
    quarantined?: QuarantinedRowInput[];
  }): Promise<{ id: number }>;
}

export function getNepalDateParts(now = new Date()): {
  now: Date;
  dateAdStr: string;
  bsYear: number;
  bsMonth: number;
  bsDay: number;
} {
  const dateAdStr = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kathmandu",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const [y, m, d] = dateAdStr.split("-").map(Number);
  const bsDate = new NepaliDate(new Date(y, m - 1, d, 12, 0, 0));
  return {
    now,
    dateAdStr,
    bsYear: bsDate.getYear(),
    bsMonth: bsDate.getMonth() + 1,
    bsDay: bsDate.getDate(),
  };
}

export function validateParsedRows(
  rows: ParsedCommodityRow[],
  commoditiesByNameNe: Map<string, CatalogCommodity>,
  defaultMeasureType: PriceMeasureType = "ARITHMETIC_MEAN"
): { valid: ValidatedPriceRow[]; quarantined: QuarantinedRowInput[] } {
  const valid: ValidatedPriceRow[] = [];
  const quarantined: QuarantinedRowInput[] = [];
  const seenCommodities = new Set<number>();

  for (const row of rows) {
    const trimmedName = row.commodityNameNe.trim();
    const snippet = JSON.stringify(row);

    if (!trimmedName) {
      quarantined.push({
        rawPayloadSnippet: snippet,
        rejectionReason: "Missing commodity name",
      });
      continue;
    }

    const commodity = commoditiesByNameNe.get(trimmedName);
    if (!commodity) {
      quarantined.push({
        rawPayloadSnippet: snippet,
        rejectionReason: `Unknown commodity: ${trimmedName}`,
      });
      continue;
    }

    if (seenCommodities.has(commodity.id)) {
      quarantined.push({
        rawPayloadSnippet: snippet,
        rejectionReason: `Duplicate commodity row in batch: ${trimmedName}`,
      });
      continue;
    }

    const parsedUnit = normalizeUnit(row.unit);
    const expectedUnit = normalizeUnit(commodity.canonicalUnit);
    if (!parsedUnit || parsedUnit !== expectedUnit) {
      quarantined.push({
        rawPayloadSnippet: snippet,
        rejectionReason: `Unit mismatch for ${trimmedName}: got "${row.unit}", expected "${commodity.canonicalUnit}"`,
      });
      continue;
    }

    const rawMin = row.minPrice;
    const rawMax = row.maxPrice;
    const rawAvg = row.avgPrice;

    // Require either explicit min+max, or avg alone (single representative rate)
    if ((rawMin === null) !== (rawMax === null)) {
      quarantined.push({
        rawPayloadSnippet: snippet,
        rejectionReason: `Incomplete min/max price pair for ${trimmedName}`,
      });
      continue;
    }

    if (rawMin === null && rawMax === null && rawAvg === null) {
      quarantined.push({
        rawPayloadSnippet: snippet,
        rejectionReason: `Missing all price fields for ${trimmedName}`,
      });
      continue;
    }

    const min = rawMin ?? rawAvg!;
    const max = rawMax ?? rawAvg!;
    const rep = rawAvg ?? Number(((min + max) / 2).toFixed(2));
    const measureType: PriceMeasureType =
      rawAvg === null ? "MIDPOINT" : defaultMeasureType;

    if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(rep)) {
      quarantined.push({
        rawPayloadSnippet: snippet,
        rejectionReason: `Non-finite price value for ${trimmedName}`,
      });
      continue;
    }

    if (min < 0 || rep <= 0) {
      quarantined.push({
        rawPayloadSnippet: snippet,
        rejectionReason: `Invalid negative or zero price for ${trimmedName} (min=${min}, rep=${rep})`,
      });
      continue;
    }

    if (max < min) {
      quarantined.push({
        rawPayloadSnippet: snippet,
        rejectionReason: `Maximum price (${max}) is less than minimum price (${min}) for ${trimmedName}`,
      });
      continue;
    }

    // Allow tiny 0.01 rounding tolerance only when rep was derived from 2-decimal midpoint
    if (rep < min || rep > max) {
      quarantined.push({
        rawPayloadSnippet: snippet,
        rejectionReason: `Representative price (${rep}) outside [${min}, ${max}] for ${trimmedName}`,
      });
      continue;
    }

    seenCommodities.add(commodity.id);
    valid.push({
      commodity,
      minPrice: Number(min.toFixed(2)),
      maxPrice: Number(max.toFixed(2)),
      representativePrice: Number(rep.toFixed(2)),
      unit: commodity.canonicalUnit,
      priceMeasureType: measureType,
      rawRow: row,
    });
  }

  return { valid, quarantined };
}

export async function ingestValidatedMarketRows(
  repo: IngestionRepository,
  input: MarketIngestInput,
  market: CatalogMarket,
  validRows: ValidatedPriceRow[],
  quarantinedRows: QuarantinedRowInput[],
  extractedCount: number,
  htmlClassification?: AmpisHtmlClassification
): Promise<MarketIngestResult> {
  const checksum = createHash("sha256")
    .update(input.rawPayload.trim())
    .digest("hex");

  if (validRows.length === 0) {
    const httpStatusOk =
      input.diagnostics?.httpStatus === undefined ||
      (input.diagnostics.httpStatus >= 200 && input.diagnostics.httpStatus < 300);
    const isNoData =
      extractedCount === 0 &&
      !input.parsedRows &&
      httpStatusOk &&
      htmlClassification === "AMPIS_NO_DATA_FOR_FILTER";

    const outcomeStatus: "NO_DATA" | "FAILED" = isNoData ? "NO_DATA" : "FAILED";
    const reason = isNoData
      ? `No published AMPIS commodity rows for market ${input.marketSlug}`
      : extractedCount === 0
      ? `No commodity rows extracted for market ${input.marketSlug}`
      : `All ${extractedCount} extracted rows failed validation for market ${input.marketSlug}`;

    const diagnosticReport =
      extractedCount === 0
        ? formatZeroRowsDiagnostics({
            marketSlug: input.marketSlug,
            rawPayload: input.rawPayload,
            metadata: input.diagnostics,
            outcome: outcomeStatus,
          })
        : undefined;

    let batchId: number | undefined;
    if (repo.recordFailedBatch) {
      const recordedBatch = await repo.recordFailedBatch({
        status: outcomeStatus,
        sourceAdapter: input.sourceAdapter,
        fetchedAt: input.fetchedAt,
        payloadChecksumSha256: checksum,
        storageKey: input.storageKey,
        rawPayload: input.rawPayload,
        recordsExtractedCount: extractedCount,
        recordsQuarantinedCount: quarantinedRows.length,
        errorLog: reason,
        quarantined: quarantinedRows,
      });
      batchId = recordedBatch.id;
    }

    return {
      marketSlug: input.marketSlug,
      status: outcomeStatus,
      ...(htmlClassification ? { classification: htmlClassification } : {}),
      ...(batchId !== undefined ? { batchId } : {}),
      extractedCount,
      acceptedCount: 0,
      insertedCount: 0,
      supersededCount: 0,
      unchangedCount: 0,
      quarantinedCount: quarantinedRows.length,
      error: reason,
      ...(diagnosticReport ? { diagnosticReport } : {}),
    };
  }

  return await repo.runInTransaction(async (tx) => {
    const batchStatus = quarantinedRows.length > 0 ? "PARTIAL" : "SUCCESS";
    const batch = await tx.createBatch({
      sourceAdapter: input.sourceAdapter,
      fetchedAt: input.fetchedAt,
      payloadChecksumSha256: checksum,
      storageKey: input.storageKey,
      rawPayload: input.rawPayload,
      status: batchStatus,
      recordsExtractedCount: extractedCount,
      recordsAcceptedCount: 0,
      recordsQuarantinedCount: quarantinedRows.length,
      errorLog: quarantinedRows.length > 0 ? `${quarantinedRows.length} rows quarantined` : null,
    });

    if (quarantinedRows.length > 0) {
      await tx.insertQuarantined(batch.id, quarantinedRows);
    }

    let insertedCount = 0;
    let supersededCount = 0;
    let unchangedCount = 0;

    for (const row of validRows) {
      const minStr = row.minPrice.toFixed(2);
      const maxStr = row.maxPrice.toFixed(2);
      const repStr = row.representativePrice.toFixed(2);

      const observation = await tx.insertSourceObservation({
        batchId: batch.id,
        marketId: market.id,
        ampisCommodityId: row.commodity.id,
        sourceSystem: input.sourceSystem,
        sourceDatasetIdentifier: input.sourceDatasetIdentifier,
        observedDateAd: input.dateAd,
        observedAtTimestamp: input.fetchedAt,
        observedPricePrimary: repStr,
        observedPriceMin: minStr,
        observedPriceMax: maxStr,
        priceMeasureType: row.priceMeasureType,
        sourceUnit: row.unit,
      });

      if (!observation || !Number.isInteger(observation.id) || observation.id <= 0) {
        throw new Error(
          `Missing valid source observation ID for ${input.marketSlug} / ${row.commodity.code}`
        );
      }

      const existing = await tx.findCurrentCanonicalPrice(
        market.id,
        row.commodity.id,
        input.dateAd
      );

      if (existing) {
        const isIdentical =
          existing.minPrice === minStr &&
          existing.maxPrice === maxStr &&
          existing.representativePrice === repStr &&
          existing.canonicalUnit === row.unit &&
          existing.sourceSystem === input.sourceSystem &&
          existing.priceMeasureType === row.priceMeasureType;

        if (isIdentical) {
          unchangedCount++;
          continue;
        }

        await tx.supersedeCanonicalPrice(
          existing.id,
          input.fetchedAt,
          `Superseded by ${input.sourceSystem} batch #${batch.id}`
        );

        const inserted = await tx.insertCanonicalPrice({
          marketId: market.id,
          ampisCommodityId: row.commodity.id,
          dateAd: input.dateAd,
          bsYear: input.bsYear,
          bsMonth: input.bsMonth,
          bsDay: input.bsDay,
          minPrice: minStr,
          maxPrice: maxStr,
          representativePrice: repStr,
          priceMeasureType: row.priceMeasureType,
          canonicalUnit: row.unit,
          sourceSystem: input.sourceSystem,
          sourceLabel: null,
          version: existing.version + 1,
          isCurrent: true,
          sourceObservationId: observation.id,
        });

        await tx.linkSupersededBy(existing.id, inserted.id);
        supersededCount++;
      } else {
        await tx.insertCanonicalPrice({
          marketId: market.id,
          ampisCommodityId: row.commodity.id,
          dateAd: input.dateAd,
          bsYear: input.bsYear,
          bsMonth: input.bsMonth,
          bsDay: input.bsDay,
          minPrice: minStr,
          maxPrice: maxStr,
          representativePrice: repStr,
          priceMeasureType: row.priceMeasureType,
          canonicalUnit: row.unit,
          sourceSystem: input.sourceSystem,
          sourceLabel: null,
          version: 1,
          isCurrent: true,
          sourceObservationId: observation.id,
        });
        insertedCount++;
      }
    }

    const acceptedCount = insertedCount + supersededCount + unchangedCount;
    await tx.updateBatchCounts(batch.id, {
      status: batchStatus,
      recordsAcceptedCount: acceptedCount,
      recordsQuarantinedCount: quarantinedRows.length,
      errorLog: quarantinedRows.length > 0 ? `${quarantinedRows.length} rows quarantined` : null,
    });

    return {
      marketSlug: input.marketSlug,
      status: "SUCCESS",
      batchId: batch.id,
      extractedCount,
      acceptedCount,
      insertedCount,
      supersededCount,
      unchangedCount,
      quarantinedCount: quarantinedRows.length,
    };
  });
}

export async function ingestMarketHtml(
  repo: IngestionRepository,
  input: MarketIngestInput,
  catalog?: {
    marketsBySlug: Map<string, CatalogMarket>;
    commoditiesByNameNe: Map<string, CatalogCommodity>;
  }
): Promise<MarketIngestResult> {
  const { marketsBySlug, commoditiesByNameNe } = catalog ?? (await repo.loadCatalog());
  const market = marketsBySlug.get(input.marketSlug);
  if (!market) {
    return {
      marketSlug: input.marketSlug,
      status: "FAILED",
      extractedCount: 0,
      acceptedCount: 0,
      insertedCount: 0,
      supersededCount: 0,
      unchangedCount: 0,
      quarantinedCount: 0,
      error: `Market not found in database: ${input.marketSlug}`,
    };
  }

  if (
    input.diagnostics?.httpStatus !== undefined &&
    (input.diagnostics.httpStatus < 200 || input.diagnostics.httpStatus >= 300)
  ) {
    const reason = `HTTP error status ${input.diagnostics.httpStatus} received for market ${input.marketSlug}`;
    const diagnosticReport = formatZeroRowsDiagnostics({
      marketSlug: input.marketSlug,
      rawPayload: input.rawPayload ?? "",
      metadata: input.diagnostics,
      outcome: "FAILED",
    });
    if (repo.recordFailedBatch) {
      await repo.recordFailedBatch({
        status: "FAILED",
        sourceAdapter: input.sourceAdapter,
        fetchedAt: input.fetchedAt,
        payloadChecksumSha256: createHash("sha256")
          .update((input.rawPayload ?? "").trim())
          .digest("hex"),
        storageKey: input.storageKey,
        rawPayload: input.rawPayload ?? "",
        recordsExtractedCount: 0,
        recordsQuarantinedCount: 0,
        errorLog: reason,
      });
    }
    return {
      marketSlug: input.marketSlug,
      status: "FAILED",
      classification: "HTTP_ERROR_PAGE",
      extractedCount: 0,
      acceptedCount: 0,
      insertedCount: 0,
      supersededCount: 0,
      unchangedCount: 0,
      quarantinedCount: 0,
      error: reason,
      diagnosticReport,
    };
  }

  if (!input.rawPayload || !input.rawPayload.trim()) {
    const reason = `Empty payload received for market ${input.marketSlug}`;
    const diagnosticReport = formatZeroRowsDiagnostics({
      marketSlug: input.marketSlug,
      rawPayload: input.rawPayload ?? "",
      metadata: input.diagnostics,
      outcome: "FAILED",
    });
    if (repo.recordFailedBatch) {
      await repo.recordFailedBatch({
        status: "FAILED",
        sourceAdapter: input.sourceAdapter,
        fetchedAt: input.fetchedAt,
        payloadChecksumSha256: createHash("sha256").update("").digest("hex"),
        storageKey: input.storageKey,
        rawPayload: "",
        recordsExtractedCount: 0,
        recordsQuarantinedCount: 0,
        errorLog: reason,
      });
    }
    return {
      marketSlug: input.marketSlug,
      status: "FAILED",
      classification: "EMPTY_HTML",
      extractedCount: 0,
      acceptedCount: 0,
      insertedCount: 0,
      supersededCount: 0,
      unchangedCount: 0,
      quarantinedCount: 0,
      error: reason,
      diagnosticReport,
    };
  }

  const parsedResult = input.parsedRows
    ? { rows: input.parsedRows, diagnostics: undefined }
    : parseAmpisHtmlWithDiagnostics(input.rawPayload);

  const { valid, quarantined } = validateParsedRows(
    parsedResult.rows,
    commoditiesByNameNe,
    input.priceMeasureType ?? "ARITHMETIC_MEAN"
  );

  return await ingestValidatedMarketRows(
    repo,
    input,
    market,
    valid,
    quarantined,
    parsedResult.rows.length,
    parsedResult.diagnostics?.detectedClassification
  );
}

export async function runMultiMarketIngestion(options: {
  marketSlugs: string[];
  fetchMarketPayload: (marketSlug: string) => Promise<{
    rawPayload: string;
    sourceDatasetIdentifier: string;
    storageKey: string;
    diagnostics?: FetchDiagnosticMetadata;
  }>;
  repo: IngestionRepository;
  sourceAdapter?: "AMPIS_PORTAL" | "KALIMATI_PORTAL" | "OPEN_DATA_NEPAL_CSV";
  sourceSystem?: string;
  dateParts?: ReturnType<typeof getNepalDateParts>;
  onZeroRowsExtracted?: (report: string, result: MarketIngestResult) => void;
}): Promise<MultiMarketIngestSummary> {
  const {
    marketSlugs,
    fetchMarketPayload,
    repo,
    sourceAdapter = "AMPIS_PORTAL",
    sourceSystem = "AMPIS",
    dateParts = getNepalDateParts(),
    onZeroRowsExtracted,
  } = options;

  const catalog = await repo.loadCatalog();
  const successfulMarkets: MarketIngestResult[] = [];
  const noDataMarkets: MarketIngestResult[] = [];
  const failedMarkets: MarketIngestResult[] = [];

  for (const marketSlug of marketSlugs) {
    try {
      const market = catalog.marketsBySlug.get(marketSlug);
      if (!market) {
        failedMarkets.push({
          marketSlug,
          status: "FAILED",
          extractedCount: 0,
          acceptedCount: 0,
          insertedCount: 0,
          supersededCount: 0,
          unchangedCount: 0,
          quarantinedCount: 0,
          error: `Market slug "${marketSlug}" is missing from markets table`,
        });
        continue;
      }

      const fetched = await fetchMarketPayload(marketSlug);
      const result = await ingestMarketHtml(
        repo,
        {
          marketSlug,
          sourceAdapter,
          sourceSystem,
          sourceDatasetIdentifier: fetched.sourceDatasetIdentifier,
          storageKey: fetched.storageKey,
          rawPayload: fetched.rawPayload,
          fetchedAt: dateParts.now,
          dateAd: dateParts.dateAdStr,
          bsYear: dateParts.bsYear,
          bsMonth: dateParts.bsMonth,
          bsDay: dateParts.bsDay,
          diagnostics: fetched.diagnostics,
        },
        catalog
      );

      if (result.status === "SUCCESS") {
        successfulMarkets.push(result);
      } else {
        if (result.diagnosticReport && onZeroRowsExtracted) {
          onZeroRowsExtracted(result.diagnosticReport, result);
        }
        if (result.status === "NO_DATA") {
          noDataMarkets.push(result);
        } else {
          failedMarkets.push(result);
        }
      }
    } catch (error: unknown) {
      const message = formatSafeDbError(error, `ingest market ${marketSlug}`);
      if (repo.recordFailedBatch) {
        try {
          await repo.recordFailedBatch({
            status: "FAILED",
            sourceAdapter,
            fetchedAt: dateParts.now,
            payloadChecksumSha256: createHash("sha256").update(message).digest("hex"),
            storageKey: `ampis/${marketSlug}/${dateParts.dateAdStr}`,
            rawPayload: "",
            recordsExtractedCount: 0,
            recordsQuarantinedCount: 0,
            errorLog: message,
          });
        } catch {
          // Best-effort failure logging; market failure is still recorded below
        }
      }

      failedMarkets.push({
        marketSlug,
        status: "FAILED",
        extractedCount: 0,
        acceptedCount: 0,
        insertedCount: 0,
        supersededCount: 0,
        unchangedCount: 0,
        quarantinedCount: 0,
        error: message,
      });
    }
  }

  const allResults = [...successfulMarkets, ...noDataMarkets, ...failedMarkets];
  const totalMarkets = marketSlugs.length;
  const totalRowsExtracted = allResults.reduce((acc, r) => acc + r.extractedCount, 0);
  const totalRecordsInserted = allResults.reduce((acc, r) => acc + r.insertedCount, 0);
  const totalRecordsQuarantined = allResults.reduce((acc, r) => acc + r.quarantinedCount, 0);
  const coveragePercentage =
    totalMarkets > 0
      ? Number(((successfulMarkets.length / totalMarkets) * 100).toFixed(1))
      : 0;

  let status: MultiMarketIngestSummary["status"];
  let exitCode: 0 | 1;

  if (totalMarkets === 0) {
    status = "COMPLETE_FAILURE";
    exitCode = 1;
  } else if (failedMarkets.length > 0) {
    status = successfulMarkets.length === 0 ? "COMPLETE_FAILURE" : "PARTIAL_FAILURE";
    exitCode = 1;
  } else {
    status =
      noDataMarkets.length === 0
        ? "SUCCESS"
        : successfulMarkets.length === 0
        ? "COMPLETE_NO_DATA"
        : "SUCCESS_WITH_NO_DATA";
    exitCode = 0;
  }

  return {
    status,
    exitCode,
    totalMarkets,
    successfulMarkets,
    noDataMarkets,
    failedMarkets,
    totalRowsExtracted,
    totalRecordsInserted,
    totalRecordsQuarantined,
    coveragePercentage,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DrizzleDbLike = { select: any; insert: any; transaction: any };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function wrapTx(tx: PgTransaction<any, any, any>): IngestionTx {
  return {
    async createBatch(input) {
      const [row] = await tx
        .insert(schema.rawIngestionBatches)
        .values({
          sourceAdapter: input.sourceAdapter,
          fetchedAt: input.fetchedAt,
          payloadChecksumSha256: input.payloadChecksumSha256,
          storageKey: input.storageKey,
          rawPayload: input.rawPayload,
          status: input.status,
          recordsExtractedCount: input.recordsExtractedCount,
          recordsAcceptedCount: input.recordsAcceptedCount,
          recordsQuarantinedCount: input.recordsQuarantinedCount,
          errorLog: input.errorLog ?? null,
        })
        .returning({ id: schema.rawIngestionBatches.id });
      return row;
    },

    async updateBatchCounts(batchId, counts) {
      await tx
        .update(schema.rawIngestionBatches)
        .set({
          status: counts.status,
          recordsAcceptedCount: counts.recordsAcceptedCount,
          recordsQuarantinedCount: counts.recordsQuarantinedCount,
          errorLog: counts.errorLog ?? null,
        })
        .where(eq(schema.rawIngestionBatches.id, batchId));
    },

    async insertQuarantined(batchId, rows) {
      if (rows.length === 0) return;
      await tx.insert(schema.quarantinedObservations).values(
        rows.map((r) => ({
          batchId,
          rawPayloadSnippet: r.rawPayloadSnippet,
          rejectionReason: r.rejectionReason,
        }))
      );
    },

    async insertSourceObservation(input) {
      const [row] = await tx
        .insert(schema.sourceObservations)
        .values({
          batchId: input.batchId,
          marketId: input.marketId,
          ampisCommodityId: input.ampisCommodityId,
          sourceSystem: input.sourceSystem,
          sourceDatasetIdentifier: input.sourceDatasetIdentifier,
          observedDateAd: input.observedDateAd,
          observedAtTimestamp: input.observedAtTimestamp,
          observedPricePrimary: input.observedPricePrimary,
          observedPriceMin: input.observedPriceMin,
          observedPriceMax: input.observedPriceMax,
          priceMeasureType: input.priceMeasureType,
          sourceUnit: input.sourceUnit,
        })
        .returning({ id: schema.sourceObservations.id });
      return row;
    },

    async findCurrentCanonicalPrice(marketId, ampisCommodityId, dateAd) {
      const rows = await tx
        .select({
          id: schema.canonicalDailyMarketPrices.id,
          marketId: schema.canonicalDailyMarketPrices.marketId,
          ampisCommodityId: schema.canonicalDailyMarketPrices.ampisCommodityId,
          dateAd: schema.canonicalDailyMarketPrices.dateAd,
          minPrice: schema.canonicalDailyMarketPrices.minPrice,
          maxPrice: schema.canonicalDailyMarketPrices.maxPrice,
          representativePrice: schema.canonicalDailyMarketPrices.representativePrice,
          priceMeasureType: schema.canonicalDailyMarketPrices.priceMeasureType,
          canonicalUnit: schema.canonicalDailyMarketPrices.canonicalUnit,
          sourceSystem: schema.canonicalDailyMarketPrices.sourceSystem,
          sourceLabel: schema.canonicalDailyMarketPrices.sourceLabel,
          version: schema.canonicalDailyMarketPrices.version,
          isCurrent: schema.canonicalDailyMarketPrices.isCurrent,
          sourceObservationId: schema.canonicalDailyMarketPrices.sourceObservationId,
        })
        .from(schema.canonicalDailyMarketPrices)
        .where(
          and(
            eq(schema.canonicalDailyMarketPrices.marketId, marketId),
            eq(schema.canonicalDailyMarketPrices.ampisCommodityId, ampisCommodityId),
            eq(schema.canonicalDailyMarketPrices.dateAd, dateAd),
            eq(schema.canonicalDailyMarketPrices.isCurrent, true)
          )
        )
        .limit(1);
      return rows[0] ?? null;
    },

    async supersedeCanonicalPrice(existingId, supersededAt, reason) {
      await tx
        .update(schema.canonicalDailyMarketPrices)
        .set({
          isCurrent: false,
          supersededAt,
          supersededReason: reason,
        })
        .where(eq(schema.canonicalDailyMarketPrices.id, existingId));
    },

    async insertCanonicalPrice(input) {
      const [row] = await tx
        .insert(schema.canonicalDailyMarketPrices)
        .values({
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
        })
        .returning({ id: schema.canonicalDailyMarketPrices.id });
      return row;
    },

    async linkSupersededBy(existingId, supersededById) {
      await tx
        .update(schema.canonicalDailyMarketPrices)
        .set({ supersededById })
        .where(eq(schema.canonicalDailyMarketPrices.id, existingId));
    },
  };
}

export function createDrizzleIngestionRepository(dbClient: DrizzleDbLike): IngestionRepository {
  return {
    async loadCatalog() {
      let allMarkets: CatalogMarket[];
      try {
        allMarkets = await dbClient
          .select({
            id: schema.markets.id,
            publicSlug: schema.markets.publicSlug,
            nameNe: schema.markets.nameNe,
          })
          .from(schema.markets);
      } catch (error: unknown) {
        throw new Error(formatSafeDbError(error, "loadCatalog: select markets"), {
          cause: error,
        });
      }

      let allCommodities: CatalogCommodity[];
      try {
        allCommodities = await dbClient
          .select({
            id: schema.ampisCommodities.id,
            code: schema.ampisCommodities.code,
            nameNe: schema.ampisCommodities.nameNe,
            canonicalUnit: schema.ampisCommodities.canonicalUnit,
          })
          .from(schema.ampisCommodities);
      } catch (error: unknown) {
        throw new Error(formatSafeDbError(error, "loadCatalog: select ampis_commodities"), {
          cause: error,
        });
      }

      return {
        marketsBySlug: new Map<string, CatalogMarket>(
          allMarkets.map((m: CatalogMarket) => [m.publicSlug, m])
        ),
        commoditiesByNameNe: new Map<string, CatalogCommodity>(
          allCommodities.map((c: CatalogCommodity) => [c.nameNe.trim(), c])
        ),
      };
    },

    async runInTransaction<T>(fn: (tx: IngestionTx) => Promise<T>): Promise<T> {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return await dbClient.transaction(async (tx: PgTransaction<any, any, any>) => {
          return await fn(wrapTx(tx));
        });
      } catch (error: unknown) {
        throw new Error(formatSafeDbError(error, "runInTransaction: market ingestion"), {
          cause: error,
        });
      }
    },

    async recordFailedBatch(input) {
      try {
        const [batch] = await dbClient
          .insert(schema.rawIngestionBatches)
          .values({
            sourceAdapter: input.sourceAdapter,
            fetchedAt: input.fetchedAt,
            payloadChecksumSha256: input.payloadChecksumSha256,
            storageKey: input.storageKey,
            rawPayload: input.rawPayload,
            status: input.status ?? "FAILED",
            recordsExtractedCount: input.recordsExtractedCount,
            recordsAcceptedCount: 0,
            recordsQuarantinedCount: input.recordsQuarantinedCount,
            errorLog: input.errorLog,
          })
          .returning({ id: schema.rawIngestionBatches.id });

        if (input.quarantined && input.quarantined.length > 0) {
          await dbClient.insert(schema.quarantinedObservations).values(
            input.quarantined.map((q) => ({
              batchId: batch.id,
              rawPayloadSnippet: q.rawPayloadSnippet,
              rejectionReason: q.rejectionReason,
            }))
          );
        }

        return batch;
      } catch (error: unknown) {
        throw new Error(formatSafeDbError(error, "recordFailedBatch: insert audit row"), {
          cause: error,
        });
      }
    },
  };
}
