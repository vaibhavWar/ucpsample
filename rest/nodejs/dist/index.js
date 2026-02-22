import "dotenv/config";
import { serve } from "@hono/node-server";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { pinoHttp } from "pino-http";
import { CheckoutService, zCompleteCheckoutRequest } from "./api/checkout.js";
import { DiscoveryService } from "./api/discovery.js";
import { OrderService } from "./api/order.js";
import { TestingService } from "./api/testing.js";
import { initDbs } from "./data/db.js";
import { ExtendedCheckoutCreateRequestSchema, ExtendedCheckoutUpdateRequestSchema, OrderSchema, } from "./models/index.js";
import { IdParamSchema, prettyValidation } from "./utils/validation.js";
const app = new Hono();
await initDbs("databases/products.db", "databases/transactions.db");
const checkoutService = new CheckoutService();
const orderService = new OrderService();
const discoveryService = new DiscoveryService();
const testingService = new TestingService(checkoutService);
// Setup logging for each request
app.use(requestId());
app.use(async (c, next) => {
    c.env.incoming.id = c.var.requestId;
    await new Promise((resolve) => pinoHttp({
        quietReqLogger: true,
        transport: {
            target: "pino-http-print",
            options: {
                destination: 1,
                all: true,
                translateTime: true,
            },
        },
    })(c.env.incoming, c.env.outgoing, () => resolve()));
    c.set("logger", c.env.incoming.log);
    await next();
});
// Middleware for Version Negotiation
app.use(async (c, next) => {
    const ucpAgent = c.req.header("UCP-Agent");
    if (ucpAgent) {
        // Simple regex to find version="YYYY-MM-DD"
        const match = ucpAgent.match(/version="([^"]+)"/);
        if (match) {
            const clientVersion = match[1];
            const serverVersion = discoveryService.ucpVersion;
            // Simple string comparison for now, assuming ISO dates.
            // Ideally we'd parse and check compatibility.
            if (clientVersion > serverVersion) {
                return c.json({ error: `Unsupported UCP version: ${clientVersion}` }, 400);
            }
        }
    }
    await next();
});
/* Root: point to discovery */
app.get("/", (c) => c.json({
    ucp: "Universal Commerce Protocol",
    discovery: "/.well-known/ucp",
    docs: "https://ucp.dev",
}));
/* A2A-style JSON-RPC endpoint for chat client (AI agent when GOOGLE_API_KEY is set) */
app.post("/", async (c) => {
    let body;
    try {
        body = await c.req.json();
    }
    catch {
        return c.json({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null }, 400);
    }
    const rpc = body;
    if (rpc.jsonrpc !== "2.0" || rpc.method !== "message/send") {
        return c.json({
            jsonrpc: "2.0",
            id: rpc.id ?? null,
            error: { code: -32601, message: "Method not found." },
        }, 200);
    }
    const contextId = rpc.params?.message?.contextId ?? crypto.randomUUID();
    const parts = (rpc.params?.message?.parts ?? []);
    // Handle checkout completion with payment_data (client sent payment instrument)
    const paymentDataPart = parts.find((p) => p.type === "data" && p.data && "a2a.ucp.checkout.payment_data" in p.data);
    const paymentInstrument = paymentDataPart?.data?.["a2a.ucp.checkout.payment_data"];
    if (paymentInstrument) {
        const { getOrCreateSession } = await import("./agent/session.js");
        const session = getOrCreateSession(contextId);
        const checkoutId = session.checkoutId;
        if (!checkoutId) {
            return c.json({
                jsonrpc: "2.0",
                id: rpc.id ?? null,
                result: {
                    contextId,
                    parts: [
                        { type: "text", text: "No checkout in progress. Add items and try again." },
                    ],
                },
            });
        }
        const port = Number(process.env.PORT) || 4000;
        const baseUrl = `http://localhost:${port}`;
        try {
            const completeRes = await fetch(`${baseUrl}/checkout-sessions/${checkoutId}/complete`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ payment_data: paymentInstrument }),
            });
            const completed = await completeRes.json().catch(() => ({}));
            if (!completeRes.ok) {
                const detail = completed.detail ?? completeRes.statusText;
                return c.json({
                    jsonrpc: "2.0",
                    id: rpc.id ?? null,
                    result: {
                        contextId,
                        parts: [
                            { type: "text", text: `Payment failed: ${detail}` },
                        ],
                    },
                });
            }
            return c.json({
                jsonrpc: "2.0",
                id: rpc.id ?? null,
                result: {
                    contextId,
                    parts: [
                        { type: "text", text: "Payment successful. Your order has been placed." },
                        { type: "data", data: { "a2a.ucp.checkout": completed } },
                    ],
                },
            });
        }
        catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            return c.json({
                jsonrpc: "2.0",
                id: rpc.id ?? null,
                result: {
                    contextId,
                    parts: [{ type: "text", text: `Payment error: ${message}` }],
                },
            });
        }
    }
    const userText = parts
        .map((p) => (p.type === "text" ? p.text : null))
        .filter(Boolean)
        .join(" ")
        .trim() || "Hello, what can you help me with?";
    const apiKey = process.env.GOOGLE_API_KEY;
    if (!apiKey) {
        return c.json({
            jsonrpc: "2.0",
            id: rpc.id ?? null,
            result: {
                contextId,
                parts: [
                    {
                        type: "text",
                        text: "AI chat is not configured. Set GOOGLE_API_KEY to enable the shopping assistant.",
                    },
                ],
            },
        });
    }
    try {
        const { runAgent } = await import("./agent/runner.js");
        const { parts: resultParts } = await runAgent(contextId, userText, apiKey);
        return c.json({
            jsonrpc: "2.0",
            id: rpc.id ?? null,
            result: {
                contextId,
                parts: resultParts.map((p) => p.type === "text" ? { type: "text", text: p.text } : { type: "data", data: p.data }),
            },
        });
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return c.json({
            jsonrpc: "2.0",
            id: rpc.id ?? null,
            result: {
                contextId,
                parts: [{ type: "text", text: `Sorry, something went wrong: ${message}` }],
            },
        });
    }
});
/* Discovery endpoints (ucp = Universal Commerce Protocol; redirect common typo "upc") */
app.get("/.well-known/upc", (c) => c.redirect("/.well-known/ucp", 302));
app.get("/.well-known/ucp", discoveryService.getMerchantProfile);
/* Checkout Capability endpoints */
app.post("/checkout-sessions", zValidator("json", ExtendedCheckoutCreateRequestSchema, prettyValidation), checkoutService.createCheckout);
app.get("/checkout-sessions/:id", zValidator("param", IdParamSchema, prettyValidation), checkoutService.getCheckout);
app.put("/checkout-sessions/:id", zValidator("param", IdParamSchema, prettyValidation), zValidator("json", ExtendedCheckoutUpdateRequestSchema, prettyValidation), checkoutService.updateCheckout);
app.post("/checkout-sessions/:id/complete", zValidator("param", IdParamSchema, prettyValidation), zValidator("json", zCompleteCheckoutRequest, prettyValidation), checkoutService.completeCheckout);
app.post("/checkout-sessions/:id/cancel", zValidator("param", IdParamSchema, prettyValidation), checkoutService.cancelCheckout);
/* Order Capability endpoints */
app.get("/orders/:id", zValidator("param", IdParamSchema, prettyValidation), orderService.getOrder);
app.put("/orders/:id", zValidator("param", IdParamSchema, prettyValidation), zValidator("json", OrderSchema, prettyValidation), orderService.updateOrder);
/* Testing endpoints */
app.post("/testing/simulate-shipping/:id", zValidator("param", IdParamSchema, prettyValidation), testingService.shipOrder);
const port = Number(process.env.PORT) || 3000;
serve({
    fetch: app.fetch,
    port,
}, (info) => {
    console.log(`Server is running on http://localhost:${info.port}`);
});
