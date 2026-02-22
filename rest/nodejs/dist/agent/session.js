/**
 * In-memory session store for agent context (contextId -> state).
 */
const sessions = new Map();
export function getOrCreateSession(contextId) {
    let state = sessions.get(contextId);
    if (!state) {
        state = { checkoutId: null, history: [] };
        sessions.set(contextId, state);
    }
    return state;
}
export function setCheckoutId(contextId, checkoutId) {
    const state = getOrCreateSession(contextId);
    state.checkoutId = checkoutId;
}
