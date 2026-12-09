import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askClaude } from '../src/claude.js';
import { PlanError } from '../src/errors.js';

// The real SDK against a stubbed fetch: no request leaves this machine.
function replyWith(text, stopReason) {
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-test',
    content: [{ type: 'text', text }], stop_reason: stopReason, stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 20 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

const ENV = { ANTHROPIC_API_KEY: 'sk-test-not-a-key' };
const INPUT = { stats: { version: 4 }, plan: { wakeTarget: '09:00' } };
const SECRET = 'Личная заметка недели';

async function failure() {
  try {
    await askClaude(INPUT, ENV);
  } catch (error) {
    return error;
  }
  assert.fail('expected an error');
}

test('a reply cut off by the token limit is reported as incomplete', async () => {
  replyWith(`{"review":"${SECRET}, и ещё`, 'max_tokens');
  const error = await failure();
  assert.ok(error instanceof PlanError);
  assert.equal(error.code, 'incomplete');
  assert.doesNotMatch(error.message, new RegExp(SECRET));
});

test('a refusal is reported as such', async () => {
  replyWith(`Не могу помочь: ${SECRET}`, 'refusal');
  const error = await failure();
  assert.ok(error instanceof PlanError);
  assert.equal(error.code, 'refused');
});

test('a reply in the wrong shape is a clear error without the reply text', async () => {
  replyWith(JSON.stringify({ review: SECRET }), 'end_turn');
  const error = await failure();
  assert.ok(error instanceof PlanError);
  assert.equal(error.code, 'bad_output');
  assert.doesNotMatch(error.message, new RegExp(SECRET));
});

test('a complete reply becomes the plan', async () => {
  replyWith(JSON.stringify({ review: 'Ровная неделя.', proposals: [] }), 'end_turn');
  const plan = await askClaude(INPUT, ENV);
  assert.equal(plan.review, 'Ровная неделя.');
  assert.deepEqual(plan.proposals, []);
  assert.equal(plan.model, 'claude-test');
});
