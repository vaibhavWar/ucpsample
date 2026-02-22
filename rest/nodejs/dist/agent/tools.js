/**
 * Agent tools: search products, get checkout, add to checkout.
 * Return values are shaped for A2A (a2a.product_results, a2a.ucp.checkout).
 */
import { v4 as uuidv4 } from "uuid";
import { getCheckoutSession, getProduct, saveCheckout, searchProducts, } from "../data/index.js";
import { getOrCreateSession, setCheckoutId } from "./session.js";
const UCP_CHECKOUT_KEY = "a2a.ucp.checkout";
function buildMinimalCheckout(productId, quantity, checkoutId) {
    const product = getProduct(productId);
    if (!product)
        throw new Error(`Product ${productId} not found`);
    const lineTotal = product.price * quantity;
    const grandTotal = lineTotal;
    return {
        id: checkoutId,
        currency: "USD",
        line_items: [
            {
                id: `line_1`,
                quantity,
                totals: [
                    { type: "subtotal", amount: lineTotal },
                    { type: "total", amount: lineTotal },
                ],
                item: {
                    id: product.id,
                    title: product.title,
                    price: product.price,
                    image_url: product.image_url,
                },
            },
        ],
        totals: [
            { type: "subtotal", amount: grandTotal },
            { type: "total", amount: grandTotal },
        ],
        status: "incomplete",
        links: [],
        payment: {
            handlers: [
                {
                    id: "example_payment_provider",
                    name: "example.payment.provider",
                    version: "1.0",
                    spec: "https://ucp.dev/specs/mock",
                    config_schema: "https://ucp.dev/schemas/mock.json",
                    instrument_schemas: [
                        "https://ucp.dev/schemas/shopping/types/card_payment_instrument.json",
                    ],
                    config: {},
                },
            ],
        },
        ucp: { version: "2022-01-01", capabilities: [] },
        fulfillment: { methods: [] },
    };
}
function addLineToExistingCheckout(existing, productId, quantity) {
    const product = getProduct(productId);
    if (!product)
        throw new Error(`Product ${productId} not found`);
    const existingLine = existing.line_items.find((li) => li.item.id === productId);
    if (existingLine) {
        existingLine.quantity += quantity;
        existingLine.totals = [
            { type: "subtotal", amount: product.price * existingLine.quantity },
            { type: "total", amount: product.price * existingLine.quantity },
        ];
    }
    else {
        const lineTotal = product.price * quantity;
        existing.line_items.push({
            id: `line_${existing.line_items.length + 1}`,
            quantity,
            totals: [
                { type: "subtotal", amount: lineTotal },
                { type: "total", amount: lineTotal },
            ],
            item: {
                id: product.id,
                title: product.title,
                price: product.price,
                image_url: product.image_url,
            },
        });
    }
    let grandTotal = 0;
    for (const line of existing.line_items) {
        grandTotal += line.item.price * line.quantity;
    }
    existing.totals = [
        { type: "subtotal", amount: grandTotal },
        { type: "total", amount: grandTotal },
    ];
    return existing;
}
/** Map DB product to chat client Product shape (a2a.product_results.results) */
function toClientProduct(p) {
    return {
        productID: p.id,
        name: p.title,
        image: p.image_url ? [p.image_url] : [],
        brand: { name: "Store" },
        offers: {
            price: (p.price / 100).toFixed(2),
            priceCurrency: "USD",
            availability: "https://schema.org/InStock",
        },
        url: `https://example.com/${p.id}`,
        description: p.title,
    };
}
export function runSearchProducts(state, query) {
    const products = searchProducts(query);
    const results = products.map(toClientProduct);
    const content = results.length > 0
        ? `Found ${results.length} product(s): ${results.map((r) => r.name).join(", ")}.`
        : "No products found matching your search.";
    return {
        "a2a.product_results": {
            content,
            results,
        },
    };
}
export function runGetCheckout(state) {
    const session = getOrCreateSession(state.contextId);
    if (!session.checkoutId) {
        return { message: "No checkout yet. Add items to create a checkout.", status: "info" };
    }
    const checkout = getCheckoutSession(session.checkoutId);
    if (!checkout) {
        session.checkoutId = null;
        return { message: "Checkout not found.", status: "error" };
    }
    return { [UCP_CHECKOUT_KEY]: checkout, status: "success" };
}
export function runAddToCheckout(state, product_id, quantity) {
    const session = getOrCreateSession(state.contextId);
    const product = getProduct(product_id);
    if (!product) {
        return { message: `Product ${product_id} not found.`, status: "error" };
    }
    let checkout;
    if (session.checkoutId) {
        const existing = getCheckoutSession(session.checkoutId);
        if (!existing) {
            session.checkoutId = null;
            checkout = buildMinimalCheckout(product_id, quantity, uuidv4());
            setCheckoutId(state.contextId, checkout.id);
        }
        else {
            checkout = addLineToExistingCheckout(existing, product_id, quantity);
        }
    }
    else {
        const checkoutId = uuidv4();
        checkout = buildMinimalCheckout(product_id, quantity, checkoutId);
        setCheckoutId(state.contextId, checkoutId);
    }
    saveCheckout(checkout.id, checkout.status, checkout);
    return { [UCP_CHECKOUT_KEY]: checkout, status: "success" };
}
export const TOOL_DECLARATIONS = [
    {
        name: "search_products",
        description: "Search the product catalog for products matching the query. Use this when the user wants to find or browse products.",
        parameters: {
            type: "OBJECT",
            properties: {
                query: {
                    type: "STRING",
                    description: "Search query (e.g. 'cookies', 'chips')",
                },
            },
            required: ["query"],
        },
    },
    {
        name: "get_checkout",
        description: "Get the current checkout session (cart). Use when the user asks to see their cart or checkout.",
        parameters: {
            type: "OBJECT",
            properties: {},
        },
    },
    {
        name: "add_to_checkout",
        description: "Add a product to the checkout (cart). Use after searching when the user wants to add an item. Requires product_id from search results.",
        parameters: {
            type: "OBJECT",
            properties: {
                product_id: {
                    type: "STRING",
                    description: "Product ID (e.g. from search_products results)",
                },
                quantity: {
                    type: "INTEGER",
                    description: "Quantity to add (default 1)",
                },
            },
            required: ["product_id"],
        },
    },
];
