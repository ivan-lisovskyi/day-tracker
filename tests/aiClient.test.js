import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configProblem, normalizeEndpoint, requestPlan } from '../js/aiClient.js';

const config = { endpoint: 'https://ai.example.workers.dev/', accessCode: 'code-code-code-code' };
const reply = (status, body) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

test('the endpoint must be https (http only for a local server)', () => {
  assert.equal(normalizeEndpoint(' https://ai.example.workers.dev/ '), 'https://ai.example.workers.dev');
  assert.equal(normalizeEndpoint('http://localhost:8787'), 'http://localhost:8787');
  assert.equal(normalizeEndpoint('http://ai.example.com'), null);
  assert.equal(normalizeEndpoint('ai.example.com'), null);
  assert.equal(normalizeEndpoint(''), null);
});

test('a request carries the access code and returns the plan', async () => {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ review: 'Ок', proposals: [] }), { status: 200 });
  };
  const plan = await requestPlan({ stats: { a: 1 }, plan: { b: 2 } }, { fetch, config });

  assert.deepEqual(plan, { review: 'Ок', proposals: [] });
  assert.equal(calls[0].url, 'https://ai.example.workers.dev/plan');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer code-code-code-code');
  assert.deepEqual(JSON.parse(calls[0].options.body), { stats: { a: 1 }, plan: { b: 2 } });
});

test('errors become messages that can be shown as is', async () => {
  const input = { stats: {}, plan: {} };
  await assert.rejects(requestPlan(input, { fetch: reply(200, {}), config: { endpoint: '', accessCode: '' } }), /настройках/);
  await assert.rejects(requestPlan(input, { fetch: reply(401, { error: 'access_code', message: 'Неверный код доступа.' }), config }),
    /Неверный код доступа/);
  await assert.rejects(requestPlan(input, { fetch: reply(502, '<html>Bad gateway</html>'), config }), /ошибкой 502/);
  await assert.rejects(requestPlan(input, { fetch: reply(200, { review: 5 }), config }), /неожиданном формате/);
  await assert.rejects(requestPlan(input, { fetch: async () => { throw new TypeError('Failed to fetch'); }, config }), /Нет связи/);
  await assert.rejects(requestPlan(input, {
    fetch: async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); }, config,
  }), /не ответил/);
});

test('works on browsers without AbortSignal.timeout (iOS before 16), and still gives up on a silent server', async () => {
  const original = AbortSignal.timeout;
  AbortSignal.timeout = undefined;
  try {
    const answers = async () => new Response(JSON.stringify({ review: 'Ок', proposals: [] }), { status: 200 });
    assert.equal((await requestPlan({ stats: {}, plan: {} }, { fetch: answers, config })).review, 'Ок');

    // A server that never answers must not leave "Claude разбирает неделю…" on forever.
    const silent = (_url, options) => new Promise((_resolve, reject) => {
      assert.ok(options.signal, 'a signal is passed even without AbortSignal.timeout');
      options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
    await assert.rejects(requestPlan({ stats: {}, plan: {} }, { fetch: silent, config, timeoutMs: 20 }), /не ответил/);
  } finally {
    AbortSignal.timeout = original;
  }
});

test('a connection lost while the reply is still arriving is reported as no connection', async () => {
  const brokenBody = () => Promise.resolve(new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError('Load failed')); },
  }), { status: 200 }));
  await assert.rejects(requestPlan({ stats: {}, plan: {} }, { fetch: brokenBody, config }), /Нет связи/);
  // A reply that is not JSON is still "unexpected format", or the server's error with its code.
  await assert.rejects(requestPlan({ stats: {}, plan: {} }, { fetch: reply(200, '<html>'), config }), /неожиданном формате/);
  await assert.rejects(requestPlan({ stats: {}, plan: {} }, { fetch: reply(502, '<html>Bad gateway</html>'), config }), /ошибкой 502/);
});

test('a minute running out while the reply is still arriving is reported as no answer', async () => {
  // The headers came, the body never ends: the abort breaks the body, not the request.
  const slowBody = (_url, options) => Promise.resolve(new Response(new ReadableStream({
    start(controller) {
      options.signal.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
    },
  }), { status: 200 }));
  await assert.rejects(requestPlan({ stats: {}, plan: {} }, { fetch: slowBody, config, timeoutMs: 20 }), /не ответил/);

  const original = AbortSignal.timeout;
  AbortSignal.timeout = undefined; // iOS before 16
  try {
    await assert.rejects(requestPlan({ stats: {}, plan: {} }, { fetch: slowBody, config, timeoutMs: 20 }), /не ответил/);
  } finally {
    AbortSignal.timeout = original;
  }
});

test('an access code with non-Latin letters gets its own message, not "no connection"', async () => {
  // `new Request` checks headers like a browser does: a header value must be Latin-1 text.
  const fetch = async (url, options) => {
    new Request(url, options);
    return new Response(JSON.stringify({ review: 'Ок', proposals: [] }), { status: 200 });
  };
  await assert.rejects(
    requestPlan({ stats: {}, plan: {} }, { fetch, config: { ...config, accessCode: 'код-доступа-1234567' } }),
    /Код доступа.*латинск/,
  );
});

test('a wrong address or code is found before any question or request', () => {
  assert.match(configProblem({ endpoint: '', accessCode: '' }), /Сначала укажи/);
  assert.match(configProblem({ endpoint: 'http://ai.example.com', accessCode: 'abc123' }), /Сначала укажи/);
  assert.match(configProblem({ endpoint: 'https://ai.example.workers.dev', accessCode: 'код' }), /латинск/);
  assert.equal(configProblem({ endpoint: 'https://ai.example.workers.dev', accessCode: '26ecb0-test' }), null);
});
