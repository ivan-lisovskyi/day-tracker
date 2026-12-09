import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeServiceWorkers, shouldUseServiceWorker } from '../js/pwa.js';

test('the service worker runs on https, and locally only with ?sw', () => {
  assert.equal(shouldUseServiceWorker(new URL('https://example.github.io/day-tracker/')), true);
  assert.equal(shouldUseServiceWorker(new URL('http://localhost:8000/?sw')), true);
  assert.equal(shouldUseServiceWorker(new URL('http://localhost:8000/')), false);
});

test('a local run without ?sw removes a worker left by an earlier ?sw visit', async () => {
  const unregistered = [];
  const container = {
    getRegistrations: async () => [1, 2].map((id) => ({ unregister: async () => { unregistered.push(id); return true; } })),
  };
  assert.equal(await removeServiceWorkers(container), 2);
  assert.deepEqual(unregistered, [1, 2]);
});
