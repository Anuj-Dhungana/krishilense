import { neonConfig } from "@neondatabase/serverless";

export async function ensureNodeWebSocket(): Promise<boolean> {
  if (typeof neonConfig.webSocketConstructor === "function") {
    return true;
  }

  if (typeof globalThis.WebSocket === "function") {
    neonConfig.webSocketConstructor = globalThis.WebSocket;
    return true;
  }

  // Fallback for Node.js v20/v21 where globalThis.WebSocket is not enabled by default
  try {
    const undici = await import("undici");
    if (typeof undici.WebSocket === "function") {
      neonConfig.webSocketConstructor = undici.WebSocket;
      return true;
    }
  } catch {
    // Let preflight surface a clear diagnostic if WebSocket cannot be configured
  }

  return false;
}
