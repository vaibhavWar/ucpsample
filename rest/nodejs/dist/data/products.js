import { getProductsDb } from "./db.js";
/**
 * Retrieves a product from the database by its ID.
 *
 * @param productId The unique identifier of the product.
 * @returns The Product object if found, otherwise undefined.
 */
export function getProduct(productId) {
    const db = getProductsDb();
    const stmt = db.prepare("SELECT id, title, price, image_url FROM products WHERE id = ?");
    const result = stmt.get(productId);
    return result;
}
/** Common words to ignore so "find me chocolate cookies" matches by "chocolate" and "cookies" only. */
const SEARCH_STOP_WORDS = new Set([
    "a", "an", "the", "i", "me", "my", "we", "us", "you", "your",
    "want", "find", "get", "show", "search", "look", "for", "to", "is", "are",
    "some", "any", "please", "need", "looking", "see", "give", "like", "have",
]);
/**
 * Search products by query. Matches when the product id or title contains
 * the full query or all meaningful words (case-insensitive). Returns all products if query is empty.
 */
export function searchProducts(query) {
    const db = getProductsDb();
    const stmt = db.prepare("SELECT id, title, price, image_url FROM products");
    const rows = (stmt.all ? stmt.all() : []);
    const q = query.trim();
    if (!q)
        return rows;
    const qLower = q.toLowerCase();
    const words = qLower
        .split(/\s+/)
        .filter((w) => w.length > 0 && !SEARCH_STOP_WORDS.has(w));
    return rows.filter((p) => {
        const idLower = (p.id ?? "").toString().toLowerCase();
        const titleLower = (p.title ?? "").toString().toLowerCase();
        // Match if full query appears (e.g. "chocolate cookies")
        if (idLower.includes(qLower) || titleLower.includes(qLower))
            return true;
        // Or match if every meaningful word appears (e.g. "find chocolate cookies" -> chocolate, cookies)
        if (words.length === 0)
            return false;
        return words.every((w) => idLower.includes(w) || titleLower.includes(w));
    });
}
