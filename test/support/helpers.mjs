import { DatabaseSync } from "node:sqlite";
import { ensureInitialized } from "../../src/schema.mjs";
import { formatINR, formatIST } from "../../src/copy.mjs";

export const BASE_TIME = Date.parse("2026-12-13T08:00:00Z");

/**
 * Wrap Node's built-in DatabaseSync with the Cloudflare Durable Object sql cursor contract.
 */
export function createNodeSqlAdapter(db) {
  let txDepth = 0;
  return {
    exec(query, ...params) {
      const rows = db.prepare(query).all(...params);
      return {
        toArray() {
          return rows;
        },
        one() {
          if (rows.length !== 1) {
            throw new Error(`Expected 1 row, got ${rows.length}`);
          }
          return rows[0];
        },
        [Symbol.iterator]() {
          return rows[Symbol.iterator]();
        }
      };
    },
    transactionSync(fn) {
      const outer = txDepth === 0;
      const savepoint = `sp_${txDepth}`;
      txDepth += 1;
      try {
        db.exec(outer ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`);
        const res = fn();
        db.exec(outer ? "COMMIT" : `RELEASE SAVEPOINT ${savepoint}`);
        return res;
      } catch (err) {
        try {
          db.exec(outer ? "ROLLBACK" : `ROLLBACK TO SAVEPOINT ${savepoint}`);
        } catch {
          // ignore secondary rollback failure
        }
        throw err;
      } finally {
        txDepth -= 1;
      }
    }
  };
}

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
