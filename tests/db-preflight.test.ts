import test from "node:test";
import assert from "node:assert/strict";
import {
  DatabasePreflightError,
  REQUIRED_INGESTION_SCHEMA,
  formatSafeDbError,
  resolveDatabaseConfig,
  runDatabasePreflight,
  type PreflightQueryRunner,
} from "../src/lib/ingestion/db-preflight";

function buildFullSchemaColumns(): Array<{ tableName: string; columnName: string }> {
  const rows: Array<{ tableName: string; columnName: string }> = [];
  for (const [tableName, cols] of Object.entries(REQUIRED_INGESTION_SCHEMA)) {
    for (const columnName of cols) {
      rows.push({ tableName, columnName });
    }
  }
  return rows;
}

const VALID_TEST_ENV = {
  DATABASE_URL: "postgresql://ci_user:ci_secret@ep-demo-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
  DATABASE_URL_UNPOOLED: "postgresql://ci_user:ci_secret@ep-demo.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
};

test("1. Missing or invalid database configuration fails preflight safely", async () => {
  assert.throws(
    () => resolveDatabaseConfig({}),
    /Missing database configuration/
  );
  assert.throws(
    () => resolveDatabaseConfig({ DATABASE_URL: "   ", DATABASE_URL_UNPOOLED: "" }),
    /Missing database configuration/
  );
  assert.throws(
    () => resolveDatabaseConfig({ DATABASE_URL: "mysql://user:pass@localhost/db" }),
    /Unsupported database URL protocol/
  );

  const dummyRunner: PreflightQueryRunner = {
    async checkConnectivity() {},
    async getPublicSchemaColumns() {
      return buildFullSchemaColumns();
    },
    async countMarkets() {
      return 12;
    },
  };

  await assert.rejects(
    () =>
      runDatabasePreflight(dummyRunner, {
        env: {},
        hasWebSocketSupport: true,
      }),
    (err: unknown) => {
      assert.ok(err instanceof DatabasePreflightError);
      assert.equal(err.code, "CONFIG_MISSING");
      return true;
    }
  );

  await assert.rejects(
    () =>
      runDatabasePreflight(dummyRunner, {
        env: VALID_TEST_ENV,
        hasWebSocketSupport: false,
      }),
    (err: unknown) => {
      assert.ok(err instanceof DatabasePreflightError);
      assert.equal(err.code, "WEBSOCKET_UNAVAILABLE");
      return true;
    }
  );
});

test("2. Connection failure preserves original error cause and exposes safe PostgreSQL diagnostics", async () => {
  const driverError = Object.assign(
    new Error("Connection terminated due to connection timeout"),
    { name: "NeonDbError", code: "08006" }
  );
  const drizzleWrapper = new Error(
    'Failed query: select "id", "public_slug", "name_ne" from "markets"',
    { cause: driverError }
  );
  drizzleWrapper.name = "DrizzleQueryError";

  const failingRunner: PreflightQueryRunner = {
    async checkConnectivity() {
      throw drizzleWrapper;
    },
    async getPublicSchemaColumns() {
      return [];
    },
    async countMarkets() {
      return 0;
    },
  };

  await assert.rejects(
    () =>
      runDatabasePreflight(failingRunner, {
        env: VALID_TEST_ENV,
        hasWebSocketSupport: true,
      }),
    (err: unknown) => {
      assert.ok(err instanceof DatabasePreflightError);
      assert.equal(err.code, "08006");
      assert.equal(err.cause, drizzleWrapper);
      assert.match(err.message, /preflight: connectivity check/);
      assert.match(err.message, /DrizzleQueryError/);
      assert.match(err.message, /NeonDbError\(code=08006\)/);
      return true;
    }
  );
});

test("3. Missing required table, missing column, or empty markets table fails preflight", async () => {
  // Missing markets table
  const missingTableRunner: PreflightQueryRunner = {
    async checkConnectivity() {},
    async getPublicSchemaColumns() {
      return buildFullSchemaColumns().filter((c) => c.tableName !== "markets");
    },
    async countMarkets() {
      return 0;
    },
  };

  await assert.rejects(
    () =>
      runDatabasePreflight(missingTableRunner, {
        env: VALID_TEST_ENV,
        hasWebSocketSupport: true,
      }),
    (err: unknown) => {
      assert.ok(err instanceof DatabasePreflightError);
      assert.equal(err.code, "SCHEMA_MISMATCH");
      assert.match(err.message, /missing tables=\[markets\]/);
      return true;
    }
  );

  // Missing canonical_daily_market_prices.source_system and markets.public_slug
  const missingColumnRunner: PreflightQueryRunner = {
    async checkConnectivity() {},
    async getPublicSchemaColumns() {
      return buildFullSchemaColumns().filter(
        (c) =>
          !(c.tableName === "canonical_daily_market_prices" && c.columnName === "source_system") &&
          !(c.tableName === "markets" && c.columnName === "public_slug")
      );
    },
    async countMarkets() {
      return 12;
    },
  };

  await assert.rejects(
    () =>
      runDatabasePreflight(missingColumnRunner, {
        env: VALID_TEST_ENV,
        hasWebSocketSupport: true,
      }),
    (err: unknown) => {
      assert.ok(err instanceof DatabasePreflightError);
      assert.equal(err.code, "SCHEMA_MISMATCH");
      assert.match(err.message, /markets\.public_slug/);
      assert.match(err.message, /canonical_daily_market_prices\.source_system/);
      return true;
    }
  );

  // Empty markets table
  const emptyMarketsRunner: PreflightQueryRunner = {
    async checkConnectivity() {},
    async getPublicSchemaColumns() {
      return buildFullSchemaColumns();
    },
    async countMarkets() {
      return 0;
    },
  };

  await assert.rejects(
    () =>
      runDatabasePreflight(emptyMarketsRunner, {
        env: VALID_TEST_ENV,
        hasWebSocketSupport: true,
      }),
    (err: unknown) => {
      assert.ok(err instanceof DatabasePreflightError);
      assert.equal(err.code, "EMPTY_MARKETS");
      return true;
    }
  );
});

test("4. Safe error logging redacts connection URLs, passwords, and env secrets", () => {
  const prevDbUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgresql://prod_admin:ultra_secret_pw@ep-prod-123.neon.tech/neondb";

  try {
    const leakyInner = Object.assign(
      new Error(
        "Failed connecting to postgresql://prod_admin:ultra_secret_pw@ep-prod-123.neon.tech/neondb with password=ultra_secret_pw and token=tok_12345"
      ),
      { sqlState: "28P01" }
    );
    const outer = new Error("Failed query: select id from markets", { cause: leakyInner });

    const formatted = formatSafeDbError(outer, "loadCatalog: select markets");
    assert.ok(!formatted.includes("ultra_secret_pw"));
    assert.ok(!formatted.includes("prod_admin"));
    assert.ok(!formatted.includes("ep-prod-123.neon.tech"));
    assert.ok(!formatted.includes("tok_12345"));
    assert.match(formatted, /code=28P01/);
    assert.match(formatted, /\[REDACTED/);
    assert.match(formatted, /loadCatalog: select markets/);
  } finally {
    if (prevDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = prevDbUrl;
    }
  }
});

test("5. Successful database preflight verifies config, schema tables/columns, and seeded markets", async () => {
  const healthyRunner: PreflightQueryRunner = {
    async checkConnectivity() {},
    async getPublicSchemaColumns() {
      return buildFullSchemaColumns();
    },
    async countMarkets() {
      return 12;
    },
  };

  const result = await runDatabasePreflight(healthyRunner, {
    env: VALID_TEST_ENV,
    hasWebSocketSupport: true,
  });

  assert.equal(result.ok, true);
  assert.equal(result.hostLabel, "neon-pooler");
  assert.equal(result.marketCount, 12);
  assert.deepEqual(result.verifiedTables, Object.keys(REQUIRED_INGESTION_SCHEMA));
});
