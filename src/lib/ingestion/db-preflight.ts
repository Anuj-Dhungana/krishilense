import { sql } from "drizzle-orm";

export const REQUIRED_INGESTION_SCHEMA: Record<string, readonly string[]> = {
  markets: ["id", "public_slug", "name_ne"],
  ampis_commodities: ["id", "code", "name_ne", "canonical_unit"],
  raw_ingestion_batches: [
    "id",
    "source_adapter",
    "fetched_at",
    "payload_checksum_sha256",
    "storage_key",
    "raw_payload",
    "status",
    "records_extracted_count",
    "records_accepted_count",
    "records_quarantined_count",
    "error_log",
  ],
  quarantined_observations: [
    "id",
    "batch_id",
    "raw_payload_snippet",
    "rejection_reason",
  ],
  source_observations: [
    "id",
    "batch_id",
    "market_id",
    "ampis_commodity_id",
    "source_system",
    "source_dataset_identifier",
    "observed_date_ad",
    "observed_at_timestamp",
    "observed_price_primary",
    "observed_price_min",
    "observed_price_max",
    "price_measure_type",
    "source_unit",
  ],
  canonical_daily_market_prices: [
    "id",
    "market_id",
    "ampis_commodity_id",
    "date_ad",
    "bs_year",
    "bs_month",
    "bs_day",
    "min_price",
    "max_price",
    "representative_price",
    "price_measure_type",
    "canonical_unit",
    "source_system",
    "source_label",
    "version",
    "is_current",
    "superseded_by_id",
    "superseded_at",
    "superseded_reason",
    "source_observation_id",
  ],
};

export interface DatabaseConfigSummary {
  httpUrl: string;
  poolUrl: string;
  usesPooledEndpointForWorker: boolean;
  hasDirectUrl: boolean;
  hostLabel: string;
}

export function resolveDatabaseConfig(
  env: Record<string, string | undefined> = process.env
): DatabaseConfigSummary {
  const pooled = env.DATABASE_URL?.trim() || "";
  const direct = env.DATABASE_URL_UNPOOLED?.trim() || "";
  const primary = direct || pooled;

  if (!primary) {
    throw new Error(
      "Missing database configuration: set DATABASE_URL or DATABASE_URL_UNPOOLED."
    );
  }

  const poolUrl = pooled || direct;
  const httpUrl = primary.replace("-pooler", "");

  for (const [label, candidate] of [
    ["HTTP", httpUrl],
    ["worker pool", poolUrl],
  ] as const) {
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new Error(`Invalid database URL format for ${label} connection.`);
    }
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      throw new Error(`Unsupported database URL protocol for ${label} connection.`);
    }
    if (!parsed.hostname) {
      throw new Error(`Missing database hostname for ${label} connection.`);
    }
  }

  const parsedPool = new URL(poolUrl);
  return {
    httpUrl,
    poolUrl,
    usesPooledEndpointForWorker: parsedPool.hostname.includes("-pooler"),
    hasDirectUrl: Boolean(direct),
    hostLabel: parsedPool.hostname.includes("-pooler") ? "neon-pooler" : "neon-direct",
  };
}

export function redactSensitiveText(input: string): string {
  let out = input;

  // Redact explicit env secret values if ever interpolated into an error string
  for (const key of [
    "DATABASE_URL",
    "DATABASE_URL_UNPOOLED",
    "ADMIN_PASSWORD",
    "ADMIN_SESSION_SECRET",
    "INTERNAL_API_SECRET",
  ]) {
    const val = process.env[key]?.trim();
    if (val && val.length >= 4) {
      out = out.split(val).join("[REDACTED]");
    }
  }

  // Redact connection string credentials and query secrets
  out = out.replace(
    /\b(?:postgres(?:ql)?|https?|wss?):\/\/[^@\s]+@[^\s/]+(?:\/[^\s?#]*)?(?:\?[^\s#]*)?/giu,
    "[REDACTED_CONNECTION_URL]"
  );
  out = out.replace(/\bBearer\s+[A-Za-z0-9._\-+/=]+/giu, "Bearer [REDACTED]");
  out = out.replace(
    /\b(password|passwd|pwd|secret|token|apikey|api_key|cookie|set-cookie|authorization)\s*[:=]\s*[^\s,;]+/giu,
    "$1=[REDACTED]"
  );

  return out;
}

export interface SafeErrorNode {
  name: string;
  code: string | null;
  message: string;
}

export function extractSafeErrorChain(error: unknown, maxDepth = 5): SafeErrorNode[] {
  const chain: SafeErrorNode[] = [];
  let current: unknown = error;
  const seen = new Set<unknown>();

  for (let depth = 0; depth < maxDepth && current !== undefined && current !== null; depth++) {
    if (typeof current === "object" && seen.has(current)) break;
    if (typeof current === "object") seen.add(current);

    if (current instanceof Error) {
      const record = current as unknown as Record<string, unknown>;
      const rawCode =
        typeof record.code === "string"
          ? record.code
          : typeof record.sqlState === "string"
          ? record.sqlState
          : typeof record.errno === "number" || typeof record.errno === "string"
          ? String(record.errno)
          : null;

      chain.push({
        name: current.name || "Error",
        code: rawCode,
        message: redactSensitiveText(current.message || "Unknown error"),
      });

      current = record.cause;
    } else if (typeof current === "object") {
      const record = current as Record<string, unknown>;
      const eventType = typeof record.type === "string" ? record.type : "object";
      const nestedMessage =
        typeof record.message === "string" && record.message.trim()
          ? record.message
          : eventType === "error"
          ? "WebSocket/stream error event"
          : String(current);
      chain.push({
        name: eventType,
        code: typeof record.code === "string" ? record.code : null,
        message: redactSensitiveText(nestedMessage),
      });
      if (record.error !== undefined && record.error !== current) {
        current = record.error;
      } else {
        break;
      }
    } else {
      chain.push({
        name: typeof current,
        code: null,
        message: redactSensitiveText(String(current)),
      });
      break;
    }
  }

  return chain;
}

export function formatSafeDbError(error: unknown, operation: string): string {
  const chain = extractSafeErrorChain(error);
  if (chain.length === 0) {
    return `[DB Error] operation="${operation}" message="Unknown database error"`;
  }

  const [primary, ...causes] = chain;
  const parts = [
    `[DB Error] operation="${operation}"`,
    `name=${primary.name}`,
    `code=${primary.code ?? "none"}`,
    `message=${JSON.stringify(primary.message)}`,
  ];

  if (causes.length > 0) {
    const causeSummary = causes
      .map(
        (c) =>
          `${c.name}(code=${c.code ?? "none"}): ${JSON.stringify(c.message)}`
      )
      .join(" <- ");
    parts.push(`cause=${causeSummary}`);
  }

  return parts.join(" ");
}

export class DatabasePreflightError extends Error {
  readonly operation: string;
  readonly code: string | null;

  constructor(
    message: string,
    options: { operation: string; code?: string | null; cause?: unknown }
  ) {
    super(redactSensitiveText(message), options.cause ? { cause: options.cause } : undefined);
    this.name = "DatabasePreflightError";
    this.operation = options.operation;
    this.code = options.code ?? null;
  }
}

export interface PreflightQueryRunner {
  checkConnectivity(): Promise<void>;
  getPublicSchemaColumns(
    tableNames: readonly string[]
  ): Promise<Array<{ tableName: string; columnName: string }>>;
  countMarkets(): Promise<number>;
}

export interface PreflightResult {
  ok: true;
  hostLabel: string;
  verifiedTables: string[];
  marketCount: number;
}

export async function runDatabasePreflight(
  runner: PreflightQueryRunner,
  options?: {
    env?: Record<string, string | undefined>;
    requiredSchema?: Record<string, readonly string[]>;
    requireNonEmptyMarkets?: boolean;
    hasWebSocketSupport?: boolean;
  }
): Promise<PreflightResult> {
  let config: DatabaseConfigSummary;
  try {
    config = resolveDatabaseConfig(options?.env);
  } catch (err) {
    throw new DatabasePreflightError(
      formatSafeDbError(err, "preflight: database configuration"),
      { operation: "preflight: database configuration", code: "CONFIG_MISSING", cause: err }
    );
  }

  if (options?.hasWebSocketSupport === false) {
    throw new DatabasePreflightError(
      '[DB Error] operation="preflight: websocket runtime" name=ConfigError code=WEBSOCKET_UNAVAILABLE message="No WebSocket constructor is available for @neondatabase/serverless Pool. Use Node.js 22+ or configure neonConfig.webSocketConstructor."',
      { operation: "preflight: websocket runtime", code: "WEBSOCKET_UNAVAILABLE" }
    );
  }

  try {
    await runner.checkConnectivity();
  } catch (err) {
    const chain = extractSafeErrorChain(err);
    const code = chain.find((c) => c.code !== null)?.code ?? null;
    throw new DatabasePreflightError(
      formatSafeDbError(err, "preflight: connectivity check"),
      { operation: "preflight: connectivity check", code, cause: err }
    );
  }

  const requiredSchema = options?.requiredSchema ?? REQUIRED_INGESTION_SCHEMA;
  const requiredTables = Object.keys(requiredSchema);

  let schemaRows: Array<{ tableName: string; columnName: string }>;
  try {
    schemaRows = await runner.getPublicSchemaColumns(requiredTables);
  } catch (err) {
    const chain = extractSafeErrorChain(err);
    const code = chain.find((c) => c.code !== null)?.code ?? null;
    throw new DatabasePreflightError(
      formatSafeDbError(err, "preflight: schema inspection"),
      { operation: "preflight: schema inspection", code, cause: err }
    );
  }

  const columnsByTable = new Map<string, Set<string>>();
  for (const row of schemaRows) {
    let set = columnsByTable.get(row.tableName);
    if (!set) {
      set = new Set<string>();
      columnsByTable.set(row.tableName, set);
    }
    set.add(row.columnName);
  }

  const missingTables: string[] = [];
  const missingColumns: string[] = [];

  for (const [tableName, requiredCols] of Object.entries(requiredSchema)) {
    const existingCols = columnsByTable.get(tableName);
    if (!existingCols) {
      missingTables.push(tableName);
      continue;
    }
    for (const col of requiredCols) {
      if (!existingCols.has(col)) {
        missingColumns.push(`${tableName}.${col}`);
      }
    }
  }

  if (missingTables.length > 0 || missingColumns.length > 0) {
    const details: string[] = [];
    if (missingTables.length > 0) {
      details.push(`missing tables=[${missingTables.join(", ")}]`);
    }
    if (missingColumns.length > 0) {
      details.push(`missing columns=[${missingColumns.join(", ")}]`);
    }
    throw new DatabasePreflightError(
      `[DB Error] operation="preflight: schema verification" code=SCHEMA_MISMATCH message="Database schema is incompatible with ingestion pipeline (${details.join("; ")}). Review and apply required Drizzle migrations before running ingestion."`,
      { operation: "preflight: schema verification", code: "SCHEMA_MISMATCH" }
    );
  }

  let marketCount = 0;
  try {
    marketCount = await runner.countMarkets();
  } catch (err) {
    const chain = extractSafeErrorChain(err);
    const code = chain.find((c) => c.code !== null)?.code ?? null;
    throw new DatabasePreflightError(
      formatSafeDbError(err, "preflight: verify markets seed"),
      { operation: "preflight: verify markets seed", code, cause: err }
    );
  }

  if (options?.requireNonEmptyMarkets !== false && marketCount === 0) {
    throw new DatabasePreflightError(
      '[DB Error] operation="preflight: verify markets seed" code=EMPTY_MARKETS message="The markets table is empty (0 rows). Seed master market data before running ingestion."',
      { operation: "preflight: verify markets seed", code: "EMPTY_MARKETS" }
    );
  }

  return {
    ok: true,
    hostLabel: config.hostLabel,
    verifiedTables: requiredTables,
    marketCount,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createDrizzlePreflightRunner(dbClient: { execute: (q: any) => Promise<any> }): PreflightQueryRunner {
  const extractRows = <T>(res: unknown): T[] => {
    if (Array.isArray(res)) return res as T[];
    if (res && typeof res === "object" && "rows" in res && Array.isArray((res as { rows: unknown }).rows)) {
      return (res as { rows: T[] }).rows;
    }
    return [];
  };

  return {
    async checkConnectivity() {
      await dbClient.execute(sql`SELECT 1 AS ok`);
    },

    async getPublicSchemaColumns(tableNames) {
      if (tableNames.length === 0) return [];
      const tableList = sql.join(
        tableNames.map((t) => sql`${t}`),
        sql`, `
      );
      const res = await dbClient.execute(sql`
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN (${tableList})
      `);
      return extractRows<{ table_name: string; column_name: string }>(res).map((r) => ({
        tableName: r.table_name,
        columnName: r.column_name,
      }));
    },

    async countMarkets() {
      const res = await dbClient.execute(sql`SELECT COUNT(*)::int AS count FROM markets`);
      const rows = extractRows<{ count: number | string }>(res);
      return Number(rows[0]?.count ?? 0);
    },
  };
}
