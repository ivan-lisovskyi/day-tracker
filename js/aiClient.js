/**
 * Talks to the worker (worker/ in this repo) that holds the Claude API key.
 * The app never sees the key: it sends the week's stats and the current plan, and gets back
 * a review and proposals.
 */
import { getAiConfig } from './state/aiConfig.js';

const TIMEOUT_MS = 60_000;

/** "https://x.workers.dev/" → "https://x.workers.dev"; null unless it is https (or a local http address). */
export function normalizeEndpoint(value) {
  const text = String(value ?? '').trim().replace(/\/+$/, '');
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) return null;
  return text;
}

/**
 * A signal that gives up after `ms`. iOS before 16 has no AbortSignal.timeout: there a timer
 * aborts it, so a server that never answers cannot leave the request waiting forever.
 */
function timeoutSignal(ms) {
  let fired = false;
  if (typeof AbortSignal.timeout === 'function') {
    const signal = AbortSignal.timeout(ms);
    signal.addEventListener('abort', () => { fired = true; });
    return { signal, fired: () => fired, clear: () => {} };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => { fired = true; controller.abort(); }, ms);
  return { signal: controller.signal, fired: () => fired, clear: () => clearTimeout(timer) };
}

/** What is wrong with the address or code before anything is sent (a message in Russian), or null. */
export function configProblem(config = getAiConfig()) {
  if (!normalizeEndpoint(config.endpoint) || !config.accessCode) {
    return 'Сначала укажи адрес сервера и код доступа в настройках.';
  }
  // The code goes into a request header, and a browser refuses to send a header with, say,
  // Cyrillic letters: without this check that refusal would show up as "no connection".
  if (/[^\x20-\x7E]/.test(config.accessCode)) {
    return 'Код доступа может содержать только латинские буквы, цифры и знаки. Проверь его в настройках.';
  }
  return null;
}

/**
 * @returns {Promise<{ review: string, proposals: object[], model?: string }>}
 * @throws {Error} with a message in Russian that can be shown as is
 */
export async function requestPlan({ stats, plan }, { fetch: fetchImpl = fetch, config = getAiConfig(), timeoutMs = TIMEOUT_MS } = {}) {
  const problem = configProblem(config);
  if (problem) throw new Error(problem);
  const endpoint = normalizeEndpoint(config.endpoint);

  const timeout = timeoutSignal(timeoutMs);
  try {
    return await sendPlan(fetchImpl, endpoint, config.accessCode, { stats, plan }, timeout);
  } finally {
    timeout.clear();
  }
}

const NO_ANSWER = 'Сервер ИИ не ответил за минуту. Попробуй ещё раз.';
const NO_CONNECTION = 'Нет связи с сервером ИИ. Проверь интернет и адрес сервера в настройках.';

async function sendPlan(fetchImpl, endpoint, accessCode, payload, timeout) {
  let response;
  try {
    response = await fetchImpl(`${endpoint}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessCode}` },
      body: JSON.stringify(payload),
      signal: timeout.signal,
    });
  } catch (error) {
    throw new Error(timeout.fired() || error?.name === 'TimeoutError'
      ? NO_ANSWER
      : NO_CONNECTION);
  }

  let body = null;
  try {
    body = await response.json();
  } catch (error) {
    // The minute ran out, or the connection broke, while the reply was still arriving.
    if (timeout.fired()) throw new Error(NO_ANSWER);
    if (!(error instanceof SyntaxError)) throw new Error(NO_CONNECTION);
    // Not JSON: handled below as an unexpected reply.
  }

  if (!response.ok) {
    throw new Error(typeof body?.message === 'string' ? body.message : `Сервер ИИ ответил ошибкой ${response.status}.`);
  }
  if (typeof body?.review !== 'string' || !Array.isArray(body.proposals)) {
    throw new Error('Сервер ИИ прислал ответ в неожиданном формате.');
  }
  return body;
}
