import { DatabaseSync } from "node:sqlite";
import { ensureInitialized } from "../../src/schema.mjs";
import { formatINR, formatIST } from "../../src/copy.mjs";
import { createNodeSqlAdapter } from "../../src/sql-driver.mjs";

export const BASE_TIME = Date.parse("2026-12-13T08:00:00Z");

export { createNodeSqlAdapter };

/**
 * Create a seeded in-memory SQLite database adapter for deterministic tests.
 * @param {number} [t0]
 */
export function createTestDb(t0 = BASE_TIME) {
  const raw = new DatabaseSync(":memory:");
  const sql = createNodeSqlAdapter(raw);
  sql.transactionSync(() => ensureInitialized(sql, t0));
  return { raw, sql };
}

/**
 * Deterministic ID and nonce factory for unit tests without hardcoding random literals in policy.
 */
export function createDeterministicHelpers(seed = 1) {
  let seq = seed;
  return {
    formatINR,
    formatIST,
    newHex12() {
      const n = (seq++ * 0x9e3779b1) >>> 0;
      return n.toString(16).toUpperCase().padStart(8, "0") +
        ((seq++ * 0x45d9f3b) & 0xffff).toString(16).toUpperCase().padStart(4, "0");
    },
    newNonce() {
      const code = 100000 + ((seq++ * 7919) % 900000);
      return String(code);
    }
  };
}
