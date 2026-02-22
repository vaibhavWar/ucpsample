/**
 * A2A response part shapes expected by the chat client.
 */

export type AgentPart =
  | { type: "text"; text: string }
  | { type: "data"; data: Record<string, unknown> };

export interface AgentSessionState {
  checkoutId: string | null;
  history: Array<{ role: "user" | "model"; parts: unknown[] }>;
}
