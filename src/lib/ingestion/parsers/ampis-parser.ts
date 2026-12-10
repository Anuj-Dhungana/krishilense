import * as cheerio from "cheerio";
import type { Element } from "domhandler";
import { redactSensitiveText } from "../db-preflight";
import { parseNepaleseNumber, normalizeUnit } from "../sanitizer";

export interface ParsedCommodityRow {
  commodityNameNe: string;
  categoryNe: string;
  unit: string;
  minPrice: number | null;
  maxPrice: number | null;
  avgPrice: number | null;
}

export type AmpisHtmlClassification =
  | "DATA_ROWS_EXTRACTED"
  | "AMPIS_NO_DATA_FOR_FILTER"
  | "MARKET_COMPARISON_PAGE"
  | "ACCESS_DENIED_OR_BOT"
  | "HTTP_ERROR_PAGE"
  | "EMPTY_HTML"
  | "UNEXPECTED_STRUCTURE";

export interface AmpisHtmlDiagnostics {
  title: string;
  tableCount: number;
  tbodyRowCount: number;
  matchingCommodityFields: number;
  hasExposedFilterForm: boolean;
  viewEmptyMessage: string;
  detectedClassification: AmpisHtmlClassification;
  htmlExcerpt: string;
}

export interface AmpisParseResult {
  rows: ParsedCommodityRow[];
  diagnostics: AmpisHtmlDiagnostics;
}

const ACCESS_DENIED_PATTERNS = [
  /access\s+denied/i,
  /\b403\b[\s:-]*forbidden/i,
  /verify\s+you\s+are\s+human/i,
  /cf-browser-verification/i,
  /attention\s+required/i,
  /enable\s+javascript\s+and\s+cookies/i,
  /captcha/i,
  /you\s+do\s+not\s+have\s+permission/i,
];

const HTTP_ERROR_PATTERNS = [
  /503\s+service\s+unavailable/i,
  /502\s+bad\s+gateway/i,
  /504\s+gateway\s+time-?out/i,
  /500\s+internal\s+server\s+error/i,
  /404\s+not\s+found/i,
  /the\s+website\s+encountered\s+an\s+unexpected\s+error/i,
  /temporarily\s+unavailable/i,
];

const AVG_SELECTOR =
  ".views-field-views-conditional-field-1, .views-field-field-market-rate-average, .views-field-field-market-rate-avg";

function cleanText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function buildSanitizedHtmlExcerpt(rawHtml: string, maxLength = 320): string {
  const $ = cheerio.load(rawHtml);
  $("script, style, noscript, iframe, svg").remove();

  const textSource =
    cleanText($("main").text()) ||
    cleanText($(".view-content").text()) ||
    cleanText($("body").text()) ||
    cleanText(rawHtml.replace(/<[^>]+>/g, " "));

  const redacted = redactSensitiveText(textSource);
  if (redacted.length <= maxLength) {
    return redacted;
  }
  return `${redacted.slice(0, maxLength - 3)}...`;
}

interface HeaderColumnMap {
  commodityIdx: number;
  unitIdx: number;
  minIdx: number;
  maxIdx: number;
  avgIdx: number;
}

function resolveHeaderColumnMap(
  $: cheerio.CheerioAPI,
  tableElement: Element
): HeaderColumnMap | null {
  const headerCells = $(tableElement)
    .find("thead tr")
    .first()
    .find("th, td");

  const effectiveHeaders =
    headerCells.length > 0
      ? headerCells
      : $(tableElement).find("tr").first().find("th");

  if (effectiveHeaders.length === 0) {
    return null;
  }

  let commodityIdx = -1;
  let marketAddressIdx = -1;
  let unitIdx = -1;
  let minIdx = -1;
  let maxIdx = -1;
  let avgIdx = -1;

  effectiveHeaders.each((idx, th) => {
    const cls = ($(th).attr("class") || "").toLowerCase();
    const text = cleanText($(th).text()).toLowerCase();

    if (
      cls.includes("field-market-rate-commodity") ||
      text.includes("कृषि उपज") ||
      text === "commodity" ||
      text.includes("commodity name")
    ) {
      commodityIdx = idx;
    } else if (
      cls.includes("field-user-address") ||
      text === "कृषि बजार" ||
      text === "market"
    ) {
      marketAddressIdx = idx;
    } else if (
      cls.includes("field-market-rate-unit") ||
      text.includes("ईकाइ") ||
      text.includes("एकाइ") ||
      text === "unit"
    ) {
      unitIdx = idx;
    } else if (
      cls.includes("field-market-rate-minimum") ||
      text.includes("न्यूनतम") ||
      text === "min" ||
      text === "minimum"
    ) {
      minIdx = idx;
    } else if (
      cls.includes("field-market-rate-maximum") ||
      text.includes("अधिकतम") ||
      text === "max" ||
      text === "maximum"
    ) {
      maxIdx = idx;
    } else if (
      cls.includes("views-conditional-field-1") ||
      cls.includes("market-rate-avg") ||
      cls.includes("market-rate-average") ||
      text.includes("औसत") ||
      text === "avg" ||
      text === "average"
    ) {
      avgIdx = idx;
    }
  });

  // Never treat a market-comparison table (market vs min/max/avg without a commodity column) as commodity rows
  if (commodityIdx < 0 || (marketAddressIdx >= 0 && commodityIdx < 0)) {
    return null;
  }

  const hasAnyPriceColumn = minIdx >= 0 || maxIdx >= 0 || avgIdx >= 0;
  if (!hasAnyPriceColumn) {
    return null;
  }

  return { commodityIdx, unitIdx, minIdx, maxIdx, avgIdx };
}

function classifyEmptyParseResult(params: {
  rawHtml: string;
  title: string;
  excerpt: string;
  tableCount: number;
  hasExposedFilterForm: boolean;
  hasComparisonTableOrForm: boolean;
  hasUnparsedDataTable: boolean;
  viewEmptyMessage: string;
}): AmpisHtmlClassification {
  if (!params.rawHtml.trim()) {
    return "EMPTY_HTML";
  }

  const combinedText = `${params.title}\n${params.excerpt}\n${params.rawHtml.slice(0, 4000)}`;

  if (ACCESS_DENIED_PATTERNS.some((pattern) => pattern.test(combinedText))) {
    return "ACCESS_DENIED_OR_BOT";
  }

  if (HTTP_ERROR_PATTERNS.some((pattern) => pattern.test(combinedText))) {
    return "HTTP_ERROR_PAGE";
  }

  if (params.hasComparisonTableOrForm && !params.hasExposedFilterForm) {
    return "MARKET_COMPARISON_PAGE";
  }

  if (
    !params.hasUnparsedDataTable &&
    (params.hasExposedFilterForm || params.viewEmptyMessage.length > 0)
  ) {
    return "AMPIS_NO_DATA_FOR_FILTER";
  }

  if (params.hasComparisonTableOrForm && params.tableCount > 0) {
    return "MARKET_COMPARISON_PAGE";
  }

  return "UNEXPECTED_STRUCTURE";
}

export function parseAmpisHtmlWithDiagnostics(html: string): AmpisParseResult {
  if (!html || !html.trim()) {
    return {
      rows: [],
      diagnostics: {
        title: "",
        tableCount: 0,
        tbodyRowCount: 0,
        matchingCommodityFields: 0,
        hasExposedFilterForm: false,
        viewEmptyMessage: "",
        detectedClassification: "EMPTY_HTML",
        htmlExcerpt: "",
      },
    };
  }

  const $ = cheerio.load(html);
  const title = cleanText($("title").text());
  const tableElements = $("table");
  const tableCount = tableElements.length;
  const tbodyRowCount = $("table tbody tr").length;
  const viewEmptyMessage = cleanText($(".view-empty").text());
  const hasExposedFilterForm =
    $("#views-exposed-form-bajar-price-list-page-1").length > 0 ||
    $('form[action*="market-price-comparison"]').length > 0;
  const hasComparisonTableOrForm =
    $("#views-exposed-form-bajar-price-list-page-3").length > 0 ||
    $("table.cols-4").length > 0 ||
    $("table tbody tr .views-field-field-user-address").length > 0;
  const hasUnparsedDataTable =
    $(".view-content table tbody tr").length > 0 ||
    $("table.cols-8 tbody tr, table.cols-5 tbody tr").length > 0;
  const htmlExcerpt = buildSanitizedHtmlExcerpt(html);

  // Reject error / access-denied pages immediately so no accidental text becomes data
  const quickCheckText = `${title}\n${htmlExcerpt}`;
  if (ACCESS_DENIED_PATTERNS.some((pattern) => pattern.test(quickCheckText))) {
    return {
      rows: [],
      diagnostics: {
        title,
        tableCount,
        tbodyRowCount,
        matchingCommodityFields: 0,
        hasExposedFilterForm,
        viewEmptyMessage,
        detectedClassification: "ACCESS_DENIED_OR_BOT",
        htmlExcerpt,
      },
    };
  }

  const rows: ParsedCommodityRow[] = [];
  let matchingCommodityFields = 0;

  tableElements.each((_, tableElement) => {
    const $table = $(tableElement);

    // Reject market-wise comparison tables (`कृषि बजार | न्यूनतम | अधिकतम | औसत`)
    const hasAddressField =
      $table.find("tbody tr .views-field-field-user-address").length > 0;
    const commodityCells = $table.find(
      "tbody tr .views-field-field-market-rate-commodity"
    );

    if (hasAddressField && commodityCells.length === 0) {
      return;
    }

    const categoryNe = cleanText($table.find("caption").text()) || "तरकारी";

    if (commodityCells.length > 0) {
      matchingCommodityFields += commodityCells.length;

      $table.find("tbody tr").each((__, tr) => {
        const $tr = $(tr);
        const commodityNameNe = cleanText(
          $tr.find(".views-field-field-market-rate-commodity").text()
        );
        if (!commodityNameNe) return;

        const rawUnit = cleanText(
          $tr.find(".views-field-field-market-rate-unit").text()
        );
        const rawMin = cleanText(
          $tr.find(".views-field-field-market-rate-minimum").text()
        );
        const rawMax = cleanText(
          $tr.find(".views-field-field-market-rate-maximum").text()
        );
        const rawAvg = cleanText($tr.find(AVG_SELECTOR).text());

        rows.push({
          commodityNameNe,
          categoryNe,
          unit: normalizeUnit(rawUnit),
          minPrice: parseNepaleseNumber(rawMin),
          maxPrice: parseNepaleseNumber(rawMax),
          avgPrice: parseNepaleseNumber(rawAvg),
        });
      });
      return;
    }

    // Fallback: Drupal Views / HTML table with explicit commodity & price column headers
    const headerMap = resolveHeaderColumnMap($, tableElement);
    if (!headerMap) {
      return;
    }

    const bodyRows =
      $table.find("tbody tr").length > 0
        ? $table.find("tbody tr")
        : $table.find("tr").slice(1);

    bodyRows.each((__, tr) => {
      const cells = $(tr).find("td");
      if (cells.length === 0) return;

      const commodityNameNe = cleanText(cells.eq(headerMap.commodityIdx).text());
      if (!commodityNameNe) return;

      matchingCommodityFields += 1;

      const rawUnit =
        headerMap.unitIdx >= 0 ? cleanText(cells.eq(headerMap.unitIdx).text()) : "";
      const rawMin =
        headerMap.minIdx >= 0 ? cleanText(cells.eq(headerMap.minIdx).text()) : "";
      const rawMax =
        headerMap.maxIdx >= 0 ? cleanText(cells.eq(headerMap.maxIdx).text()) : "";
      const rawAvg =
        headerMap.avgIdx >= 0 ? cleanText(cells.eq(headerMap.avgIdx).text()) : "";

      rows.push({
        commodityNameNe,
        categoryNe,
        unit: normalizeUnit(rawUnit),
        minPrice: parseNepaleseNumber(rawMin),
        maxPrice: parseNepaleseNumber(rawMax),
        avgPrice: parseNepaleseNumber(rawAvg),
      });
    });
  });

  const detectedClassification: AmpisHtmlClassification =
    rows.length > 0
      ? "DATA_ROWS_EXTRACTED"
      : classifyEmptyParseResult({
          rawHtml: html,
          title,
          excerpt: htmlExcerpt,
          tableCount,
          hasExposedFilterForm,
          hasComparisonTableOrForm,
          hasUnparsedDataTable,
          viewEmptyMessage,
        });

  return {
    rows,
    diagnostics: {
      title,
      tableCount,
      tbodyRowCount,
      matchingCommodityFields,
      hasExposedFilterForm,
      viewEmptyMessage,
      detectedClassification,
      htmlExcerpt,
    },
  };
}

export function parseAmpisHtml(html: string): ParsedCommodityRow[] {
  return parseAmpisHtmlWithDiagnostics(html).rows;
}
