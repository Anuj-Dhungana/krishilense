import { neon, neonConfig, Pool } from "@neondatabase/serverless";
import { drizzle as drizzleHttp } from "drizzle-orm/neon-http";
import { drizzle as drizzleServerless } from "drizzle-orm/neon-serverless";
import * as schema from "./schema";
import { formatSafeDbError, resolveDatabaseConfig } from "../lib/ingestion/db-preflight";

const dbConfig = resolveDatabaseConfig();

if (!neonConfig.webSocketConstructor && typeof globalThis.WebSocket === "function") {
  neonConfig.webSocketConstructor = globalThis.WebSocket;
}

// -----------------------------------------------------------------------------
// 1. HTTP Application Client (For Next.js Server Components & Route Handlers)
// Stateless HTTPS queries over Port 443 to Neon direct compute.
// -----------------------------------------------------------------------------
const sql = neon(dbConfig.httpUrl);
export const db = drizzleHttp(sql, { schema });

// -----------------------------------------------------------------------------
// 2. Pooled WebSocket Client (For CLI scripts, batch workers, and transactions)
// Uses Neon WebSocket tunnel (wss://.../v2) over Port 443.
// -----------------------------------------------------------------------------
let workerPoolInstance: Pool | null = null;
let workerDbInstance: ReturnType<typeof drizzleServerless> | null = null;

export function getWorkerDb() {
  const activeConfig = resolveDatabaseConfig();
  if (!neonConfig.webSocketConstructor && typeof globalThis.WebSocket === "function") {
    neonConfig.webSocketConstructor = globalThis.WebSocket;
  }

  if (!workerDbInstance) {
    workerPoolInstance = new Pool({
      connectionString: activeConfig.poolUrl,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 20000,
    });
    workerPoolInstance.on("error", (err: unknown) => {
      console.error(formatSafeDbError(err, "worker pool idle error"));
    });
    workerPoolInstance.on("connect", (client: unknown) => {
      const emitter = client as {
        on?: (event: string, listener: (err: unknown) => void) => void;
      };
      if (typeof emitter?.on === "function") {
        emitter.on("error", (err: unknown) => {
          console.error(formatSafeDbError(err, "worker pool client error"));
        });
      }
    });
    workerDbInstance = drizzleServerless(workerPoolInstance, { schema });
  }

  return workerDbInstance;
}

export async function closeWorkerDb(): Promise<void> {
  if (workerPoolInstance) {
    await workerPoolInstance.end();
    workerPoolInstance = null;
    workerDbInstance = null;
  }
}
