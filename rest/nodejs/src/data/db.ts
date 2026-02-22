/**
 * Database layer: uses better-sqlite3 when available (native build).
 * Falls back to sql.js (WASM) when native bindings are missing (e.g. Windows without build tools).
 */

import { createRequire } from "module";

const require = createRequire(import.meta.url);

let productsDb: DbLike | null = null;
let transactionsDb: DbLike | null = null;

/** Minimal interface used by products, transactions, inventory. */
export interface DbLike {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): { changes: number };
    all?(...params: unknown[]): unknown[];
  };
}

function tryLoadBetterSqlite3(): (new (path: string) => DbLike) | null {
  try {
    const Database = require("better-sqlite3");
    return Database as new (path: string) => DbLike;
  } catch {
    return null;
  }
}

interface SqlJsStatement {
  step(): boolean;
  getAsObject(): Record<string, unknown>;
  free(): void;
}

interface SqlJsDatabase {
  exec(sql: string): void;
  run(sql: string, params?: unknown[] | Record<string, unknown>): void;
  getRowsModified(): number;
  prepare(sql: string, params?: unknown[] | Record<string, unknown>): SqlJsStatement;
}

function createSqlJsAdapter(
  SqlDb: new (data?: Uint8Array) => SqlJsDatabase,
): new (path: string) => DbLike {
  return class SqlJsAdapter implements DbLike {
    private db: SqlJsDatabase;

    constructor(_path: string) {
      this.db = new SqlDb();
    }

    exec(sql: string): void {
      this.db.exec(sql);
    }

    prepare(sql: string): {
      get(...params: unknown[]): unknown;
      run(...params: unknown[]): { changes: number };
      all(...params: unknown[]): unknown[];
    } {
      const db = this.db;
      return {
        get(...params: unknown[]) {
          const stmt = db.prepare(sql, params.length ? params : undefined);
          try {
            return stmt.step() ? (stmt.getAsObject() as unknown) : undefined;
          } finally {
            stmt.free();
          }
        },
        run(...params: unknown[]) {
          db.run(sql, params.length ? params : undefined);
          return { changes: db.getRowsModified() };
        },
        all(...params: unknown[]) {
          const stmt = db.prepare(sql, params.length ? params : undefined);
          const rows: unknown[] = [];
          try {
            while (stmt.step()) rows.push(stmt.getAsObject() as unknown);
            return rows;
          } finally {
            stmt.free();
          }
        },
      };
    }
  };
}

/**
 * Initializes the SQLite database connections for products and transactions.
 * Uses better-sqlite3 if available; otherwise falls back to in-memory sql.js (no native build required).
 *
 * @param productsPath Path to the products SQLite database file (used only with better-sqlite3).
 * @param transactionsPath Path to the transactions SQLite database file (used only with better-sqlite3).
 */
export async function initDbs(
  productsPath: string,
  transactionsPath: string,
): Promise<void> {
  const BetterSqlite3 = tryLoadBetterSqlite3();

  if (BetterSqlite3) {
    try {
      productsDb = new BetterSqlite3(productsPath);
      transactionsDb = new BetterSqlite3(transactionsPath);
      runSchema();
      return;
    } catch {
      productsDb = null;
      transactionsDb = null;
    }
  }

  console.warn(
    "better-sqlite3 native module not available (e.g. missing build on Windows). Using sql.js in-memory database. Data will not persist.",
  );
  const initSqlJs = (await import("sql.js")).default;
  const SQL = await initSqlJs();
  const Adapter = createSqlJsAdapter(SQL.Database as new (data?: Uint8Array) => SqlJsDatabase);
  productsDb = new Adapter(productsPath);
  transactionsDb = new Adapter(transactionsPath);
  runSchema();
}

function runSchema(): void {
  if (!productsDb || !transactionsDb) return;

  productsDb.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      title TEXT,
      price INTEGER,
      image_url TEXT
    )
  `);

  transactionsDb.exec(`
    CREATE TABLE IF NOT EXISTS inventory (
      product_id TEXT PRIMARY KEY,
      quantity INTEGER DEFAULT 0
    )
  `);

  transactionsDb.exec(`
    CREATE TABLE IF NOT EXISTS checkouts (
      id TEXT PRIMARY KEY,
      status TEXT,
      data TEXT
    )
  `);

  transactionsDb.exec(`
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      data TEXT
    )
  `);

  transactionsDb.exec(`
    CREATE TABLE IF NOT EXISTS request_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      method TEXT,
      url TEXT,
      checkout_id TEXT,
      payload TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  transactionsDb.exec(`
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key TEXT PRIMARY KEY,
      request_hash TEXT,
      response_status INTEGER,
      response_body TEXT
    )
  `);

  seedProductsIfEmpty();
  seedInventoryIfEmpty();
}

/** Seed default products when the catalog is empty (e.g. in-memory DB). */
function seedProductsIfEmpty(): void {
  if (!productsDb) return;
  const row = productsDb.prepare("SELECT COUNT(*) as c FROM products").get() as
    | { c: number }
    | undefined;
  if (!row || row.c !== 0) return;
  const insert = productsDb.prepare(
    "INSERT OR IGNORE INTO products (id, title, price, image_url) VALUES (?, ?, ?, ?)",
  );
  const seed: [string, string, number, string][] = [
    ["cookie-1", "Chocolate Chip Cookies", 399, ""],
    ["cookie-2", "Oatmeal Raisin Cookies", 349, ""],
    ["chips-1", "Potato Chips", 299, ""],
    ["chips-2", "Tortilla Chips", 279, ""],
    ["soda-1", "Cola Soda", 199, ""],
    ["soda-2", "Lemonade", 249, ""],
    ["snack-1", "Granola Bar", 149, ""],
    ["snack-2", "Mixed Nuts", 499, ""],
  ];
  for (const [id, title, price, image_url] of seed) {
    insert.run(id, title, price, image_url);
  }
}

/** Seed inventory when empty so checkout complete can reserve stock. */
function seedInventoryIfEmpty(): void {
  if (!productsDb || !transactionsDb) return;
  const invRow = transactionsDb
    .prepare("SELECT COUNT(*) as c FROM inventory")
    .get() as { c: number } | undefined;
  if (invRow && invRow.c !== 0) return;
  const productRows = (productsDb.prepare("SELECT id FROM products").all?.() ??
    []) as { id: string }[];
  const insert = transactionsDb.prepare(
    "INSERT OR REPLACE INTO inventory (product_id, quantity) VALUES (?, ?)",
  );
  const defaultQty = 100;
  for (const row of productRows) {
    insert.run(row.id, defaultQty);
  }
}

/**
 * Returns the initialized products database instance.
 * Throws an error if initDbs has not been called.
 */
export function getProductsDb(): DbLike {
  if (!productsDb) {
    throw new Error("Products DB not initialized. Call initDbs first.");
  }
  return productsDb;
}

/**
 * Returns the initialized transactions database instance.
 * Throws an error if initDbs has not been called.
 */
export function getTransactionsDb(): DbLike {
  if (!transactionsDb) {
    throw new Error("Transactions DB not initialized. Call initDbs first.");
  }
  return transactionsDb;
}
