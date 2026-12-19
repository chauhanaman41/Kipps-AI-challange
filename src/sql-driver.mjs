import { DatabaseSync } from "node:sqlite";

/**
 * Wrap Node's built-in DatabaseSync with the Cloudflare Durable Object sql cursor contract.
 * Supports positional bindings, synchronous transactions with rollback, and nested savepoints.
 * @param {import('node:sqlite').DatabaseSync} db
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
 * Open a SQLite database (in-memory or disk) with foreign keys, busy timeout, and WAL for disk files.
 * @param {string} [filename=":memory:"]
 */
export function openClinicDatabase(filename = ":memory:") {
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  if (filename !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
  }
  const sql = createNodeSqlAdapter(db);
  return {
    db,
    sql,
    close() {
      db.close();
    }
  };
}
