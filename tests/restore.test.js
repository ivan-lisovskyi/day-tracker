import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serializeBackup } from '../js/logic/backup.js';
import { createInitialData } from '../js/state/schema.js';

// Restoring a backup when the phone cannot save it: the user must be told, and nothing may change.
const memory = new Map();
let full = false;
globalThis.localStorage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => {
    if (full) throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
    memory.set(key, String(value));
  },
  removeItem: (key) => memory.delete(key),
  key: (index) => [...memory.keys()][index] ?? null,
  get length() { return memory.size; },
};
globalThis.window = { confirm: () => true };

const { restoreBackup } = await import('../js/ui/backup.js');
const store = await import('../js/state/store.js');

function backupFile() {
  const data = createInitialData();
  data.days['2026-11-20'] = { mode: 'normal', done: {}, minimum: {}, applications: 3 };
  const text = serializeBackup(data, '2026-11-21T10:00');
  return { text: async () => text };
}

test('a restore that cannot be saved says so and leaves the current data in place', async () => {
  store.updateDay('2026-11-21', (d) => { d.applications = 1; });
  const before = memory.get('day-tracker');

  full = true;
  const result = await restoreBackup(backupFile());
  full = false;

  assert.equal(result.ok, false);
  assert.match(result.text, /не удалось/i);
  assert.equal(memory.get('day-tracker'), before);
  assert.equal(store.getData().days['2026-11-20'], undefined); // the screen still shows what is saved
});

test('a restore that is saved reports success', async () => {
  const result = await restoreBackup(backupFile());
  assert.equal(result.ok, true);
  assert.equal(JSON.parse(memory.get('day-tracker')).days['2026-11-20'].applications, 3);
});
