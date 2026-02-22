/**
 * In-memory session store for agent context (contextId -> state).
 */

import type { AgentSessionState } from "./types.js";

const sessions = new Map<string, AgentSessionState>();

export function getOrCreateSession(contextId: string): AgentSessionState {
  let state = sessions.get(contextId);
  if (!state) {
    state = { checkoutId: null, history: [] };
    sessions.set(contextId, state);
  }
  return state;
}

export function setCheckoutId(contextId: string, checkoutId: string | null): void {
  const state = getOrCreateSession(contextId);
  state.checkoutId = checkoutId;
}
