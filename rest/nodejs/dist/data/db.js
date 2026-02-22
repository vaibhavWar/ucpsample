/**
 * Database layer: uses better-sqlite3 when available (native build).
 * Falls back to sql.js (WASM) when native bindings are missing (e.g. Windows without build tools).
 */
import { createRequire } from "module";
const require = createRequire(import.meta.url);
let productsDb = null;
let transactionsDb = null;
function tryLoadBetterSqlite3() {
    try {
        const Database = require("better-sqlite3");
        return Database;
    }
    catch {
        return null;
    }
}
function createSqlJsAdapter(SqlDb) {
    return class SqlJsAdapter {
        db;
        constructor(_path) {
            this.db = new SqlDb();
        }
        exec(sql) {
            this.db.exec(sql);
        }
        prepare(sql) {
            const db = this.db;
            return {
                get(...params) {
                    const stmt = db.prepare(sql, params.length ? params : undefined);
                    try {
                        return stmt.step() ? stmt.getAsObject() : undefined;
                    }
                    finally {
                        stmt.free();
                    }
                },
                run(...params) {
                    db.run(sql, params.length ? params : undefined);
                    return { changes: db.getRowsModified() };
                },
                all(...params) {
                    const stmt = db.prepare(sql, params.length ? params : undefined);
                    const rows = [];
                    try {
                        while (stmt.step())
                            rows.push(stmt.getAsObject());
                        return rows;
                    }
                    finally {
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
export async function initDbs(productsPath, transactionsPath) {
    const BetterSqlite3 = tryLoadBetterSqlite3();
    if (BetterSqlite3) {
        try {
            productsDb = new BetterSqlite3(productsPath);
            transactionsDb = new BetterSqlite3(transactionsPath);
            runSchema();
            return;
        }
        catch {
            productsDb = null;
            transactionsDb = null;
        }
    }
    console.warn("better-sqlite3 native module not available (e.g. missing build on Windows). Using sql.js in-memory database. Data will not persist.");
    const initSqlJs = (await import("sql.js")).default;
    const SQL = await initSqlJs();
    const Adapter = createSqlJsAdapter(SQL.Database);
    productsDb = new Adapter(productsPath);
    transactionsDb = new Adapter(transactionsPath);
    runSchema();
}
function runSchema() {
    if (!productsDb || !transactionsDb)
        return;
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
function seedProductsIfEmpty() {
    if (!productsDb)
        return;
    const row = productsDb.prepare("SELECT COUNT(*) as c FROM products").get();
    if (!row || row.c !== 0)
        return;
    const insert = productsDb.prepare("INSERT OR IGNORE INTO products (id, title, price, image_url) VALUES (?, ?, ?, ?)");
    const seed = [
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
function seedInventoryIfEmpty() {
    if (!productsDb || !transactionsDb)
        return;
    const invRow = transactionsDb
        .prepare("SELECT COUNT(*) as c FROM inventory")
        .get();
    if (invRow && invRow.c !== 0)
        return;
    const productRows = (productsDb.prepare("SELECT id FROM products").all?.() ??
        []);
    const insert = transactionsDb.prepare("INSERT OR REPLACE INTO inventory (product_id, quantity) VALUES (?, ?)");
    const defaultQty = 100;
    for (const row of productRows) {
        insert.run(row.id, defaultQty);
    }
}
/**
 * Returns the initialized products database instance.
 * Throws an error if initDbs has not been called.
 */
export function getProductsDb() {
    if (!productsDb) {
        throw new Error("Products DB not initialized. Call initDbs first.");
    }
    return productsDb;
}
/**
 * Returns the initialized transactions database instance.
 * Throws an error if initDbs has not been called.
 */
export function getTransactionsDb() {
    if (!transactionsDb) {
        throw new Error("Transactions DB not initialized. Call initDbs first.");
    }
    return transactionsDb;
}
