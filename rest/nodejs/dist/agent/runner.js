/**
 * Agent runner: Gemini with function calling, returns A2A-style parts.
 */
import { FunctionCallingConfigMode, GoogleGenAI, } from "@google/genai";
import { runAddToCheckout, runGetCheckout, runSearchProducts, TOOL_DECLARATIONS, } from "./tools.js";
const MODEL = "gemini-2.5-flash";
const MAX_TOOL_ROUNDS = 40;
const functionDeclarations = TOOL_DECLARATIONS.map((t) => ({
    name: t.name,
    description: t.description,
    parametersJsonSchema: {
        type: "object",
        properties: t.parameters.properties,
        required: t.parameters.required ?? [],
    },
}));
export async function runAgent(contextId, userMessage, apiKey) {
    const ai = new GoogleGenAI({ apiKey });
    const state = { contextId };
    const contents = [
        {
            role: "user",
            parts: [{ text: userMessage }],
        },
    ];
    let lastToolResult = null;
    let round = 0;
    while (round < MAX_TOOL_ROUNDS) {
        round += 1;
        const response = await ai.models.generateContent({
            model: MODEL,
            contents: contents,
            config: {
                systemInstruction,
                tools: [{ functionDeclarations }],
                toolConfig: {
                    functionCallingConfig: {
                        mode: FunctionCallingConfigMode.ANY,
                        allowedFunctionNames: TOOL_DECLARATIONS.map((t) => t.name),
                    },
                },
            },
        });
        const text = response.text?.trim();
        const functionCalls = response.functionCalls;
        if (functionCalls && functionCalls.length > 0) {
            for (const fc of functionCalls) {
                const name = fc.name;
                const args = (fc.args ?? {});
                let result;
                try {
                    if (name === "search_products") {
                        result = runSearchProducts(state, args.query ?? "");
                    }
                    else if (name === "get_checkout") {
                        result = runGetCheckout(state);
                    }
                    else if (name === "add_to_checkout") {
                        result = runAddToCheckout(state, args.product_id ?? "", args.quantity ?? 1);
                    }
                    else {
                        result = { error: `Unknown tool: ${name}` };
                    }
                }
                catch (err) {
                    result = {
                        error: err instanceof Error ? err.message : String(err),
                    };
                }
                lastToolResult = result;
                contents.push({
                    role: "model",
                    parts: [
                        {
                            functionCall: {
                                name,
                                args,
                            },
                        },
                    ],
                });
                contents.push({
                    role: "user",
                    parts: [
                        {
                            functionResponse: {
                                name,
                                response: result,
                            },
                        },
                    ],
                });
            }
            continue;
        }
        // No function calls: we have a final text response (or empty)
        const parts = [];
        if (lastToolResult) {
            if ("a2a.product_results" in lastToolResult) {
                parts.push({
                    type: "data",
                    data: { "a2a.product_results": lastToolResult["a2a.product_results"] },
                });
            }
            if ("a2a.ucp.checkout" in lastToolResult) {
                parts.push({
                    type: "data",
                    data: { "a2a.ucp.checkout": lastToolResult["a2a.ucp.checkout"] },
                });
            }
        }
        if (text) {
            parts.push({ type: "text", text });
        }
        if (parts.length === 0) {
            parts.push({
                type: "text",
                text: "I'm not sure how to help with that. You can ask me to search for products or add items to your cart.",
            });
        }
        return { parts, contextId };
    }
    // Hit round limit: still return any tool result we have so the user gets something useful
    const fallbackParts = [];
    if (lastToolResult) {
        if ("a2a.product_results" in lastToolResult) {
            fallbackParts.push({
                type: "data",
                data: { "a2a.product_results": lastToolResult["a2a.product_results"] },
            });
        }
        if ("a2a.ucp.checkout" in lastToolResult) {
            fallbackParts.push({
                type: "data",
                data: { "a2a.ucp.checkout": lastToolResult["a2a.ucp.checkout"] },
            });
        }
    }
    fallbackParts.push({
        type: "text",
        text: fallbackParts.length > 0
            ? "Here’s what I have so far. If you need more, try a shorter request."
            : "That request took too many steps. Please try again with a simpler question.",
    });
    return { parts: fallbackParts, contextId };
}
const systemInstruction = `You are a helpful shopping assistant. You can:
- search_products: Search the catalog by keyword (e.g. "cookies", "chips").
- get_checkout: Show the current cart/checkout.
- add_to_checkout: Add a product to the cart (use product_id from search results, quantity defaults to 1).

When the user asks to find or search for something, use search_products first. When they want to add an item, use add_to_checkout with the product_id from the search. Be concise and friendly.`;
