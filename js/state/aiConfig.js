/**
 * Settings and state of "Подстроить план с ИИ" that live outside the main data:
 * - the server address and the personal access code (kept out of the JSON backup on purpose:
 *   a backup file may be shared, the access code must not be);
 * - the last review with its proposals, so closing the app mid-review does not lose it.
 */
const CONFIG_KEY = 'day-tracker:ai';
const SESSION_KEY = 'day-tracker:ai-plan';

/** Filled in once the worker is deployed; until then the address is typed in Settings. */
export const DEFAULT_ENDPOINT = 'https://day-tracker-ai.day-tracker-ai.workers.dev';

function read(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return typeof value === 'object' && value !== null ? value : null;
  } catch {
    return null; // storage blocked or the value is not JSON
  }
}

/** @returns {boolean} false when storage refused it (full or blocked) */
function write(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** @returns {{ endpoint: string, accessCode: string }} */
export function getAiConfig() {
  const saved = read(CONFIG_KEY) ?? {};
  return {
    endpoint: typeof saved.endpoint === 'string' && saved.endpoint ? saved.endpoint : DEFAULT_ENDPOINT,
    accessCode: typeof saved.accessCode === 'string' ? saved.accessCode : '',
  };
}

export function setAiConfig(patch) {
  write(CONFIG_KEY, { ...getAiConfig(), ...patch });
}

export const isAiConfigured = () => {
  const { endpoint, accessCode } = getAiConfig();
  return Boolean(endpoint && accessCode);
};

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The saved review: { weekStart, review, model, proposals: [{ …, status, undo?, shown? }] }, or null.
 * A damaged entry reads as a rejected proposal, and an accepted one with nothing to undo it with as
 * kept, so the card neither breaks nor offers what it cannot do. Every proposal keeps its place:
 * the buttons and the "replace?" question go by position.
 */
export function loadPlanSession() {
  const session = unsavedJson === null ? read(SESSION_KEY) : JSON.parse(unsavedJson);
  if (!session || typeof session.weekStart !== 'string' || !Array.isArray(session.proposals)) return null;
  return {
    ...session,
    review: typeof session.review === 'string' ? session.review : '',
    proposals: session.proposals.map((proposal) => {
      if (!isRecord(proposal)) return { status: 'rejected' };
      if (proposal.status === 'accepted' && !isRecord(proposal.undo)) return { ...proposal, status: 'kept' };
      return proposal;
    }),
  };
}

// The review as last saved, if storage refused it (full or blocked): kept here while the app is open,
// so a reply and its undo records are not lost at once. Storage still holds the one before it.
let unsavedJson = null;

export function savePlanSession(session) {
  unsavedJson = write(SESSION_KEY, session) ? null : JSON.stringify(session);
}

/** True while the review exists only in memory: it is gone (the one before comes back) after a restart. */
export const isPlanSessionUnsaved = () => unsavedJson !== null;
