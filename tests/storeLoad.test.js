import { test } from 'node:test';
import assert from 'node:assert/strict';

// What happens when the stored data cannot be loaded. store.js keeps the loaded data in the module,
// so every case imports its own fresh copy (a different query string is a different module).
const memory = new Map();
let refuse = () => false; // (key) => true makes setItem throw for that key, like a full storage
globalThis.localStorage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => {
    if (refuse(key)) throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
    memory.set(key, String(value));
  },
  removeItem: (key) => memory.delete(key),
  key: (index) => [...memory.keys()][index] ?? null,
  get length() { return memory.size; },
};

let fresh = 0;
const loadStore = () => import(`../js/state/store.js?case=${fresh += 1}`);

function reset(raw) {
  memory.clear();
  refuse = () => false;
  if (raw !== undefined) memory.set('day-tracker', raw);
}

test('unreadable data is kept aside and offered back, then the app starts fresh', async () => {
  reset('{"schemaVersion":1,"days":{"2026-11-20":');
  const store = await loadStore();

  assert.deepEqual(store.getData().days, {});
  const copies = store.listUnreadableCopies();
  assert.equal(copies.length, 1);
  assert.equal(copies[0].text, '{"schemaVersion":1,"days":{"2026-11-20":');
  // The copy is safe, so the fresh start is saved at once: the next launch must not copy it again.
  assert.deepEqual(JSON.parse(memory.get('day-tracker')).days, {});
  const again = await loadStore();
  assert.equal(again.listUnreadableCopies().length, 1);

  store.updateDay('2026-11-21', (d) => { d.applications = 1; });
  assert.equal(store.listUnreadableCopies().length, 1); // still there after the first save

  store.removeUnreadableCopy(store.listUnreadableCopies()[0]);
  assert.equal(store.listUnreadableCopies().length, 0);
});

test('removing the offered copy keeps older copies, which are offered next', async () => {
  reset('{"broken":');
  memory.set('day-tracker:unreadable:1000', 'older copy');
  const store = await loadStore();
  store.getData(); // the app reads the data before showing the banner
  const [newest, older] = store.listUnreadableCopies();
  assert.equal(newest.text, '{"broken":');
  assert.equal(older.text, 'older copy');
  store.removeUnreadableCopy(newest);
  assert.deepEqual(store.listUnreadableCopies().map((c) => c.text), ['older copy']);
});

test('data from a newer version of the app is never replaced', async () => {
  const newer = JSON.stringify({ schemaVersion: 99, settings: {}, days: { '2026-11-20': { mode: 'normal' } } });
  reset(newer);
  const store = await loadStore();

  assert.throws(() => store.getData(), { code: 'newer-version' });
  assert.throws(() => store.update(() => {}), { code: 'newer-version' });
  assert.equal(store.replaceAll({ schemaVersion: 1, settings: {}, days: {} }), false); // a restore must not replace it
  assert.equal(memory.get('day-tracker'), newer);
  assert.equal(store.getStoredText(), newer); // offered as a file as it is
  assert.equal(store.listUnreadableCopies().length, 0);
});

test('if the unreadable copy cannot be kept aside, the stored data is not overwritten', async () => {
  const broken = '{"schemaVersion":1,"days":';
  reset(broken);
  refuse = (key) => key.startsWith('day-tracker:unreadable:');
  const store = await loadStore();

  assert.deepEqual(store.getData().days, {});
  assert.equal(store.listUnreadableCopies()[0].text, broken); // still offered, from memory
  store.updateDay('2026-11-21', (d) => { d.applications = 1; });
  assert.equal(memory.get('day-tracker'), broken);
  assert.ok(store.getSaveError());

  // Once the copy is saved to a file and dismissed, saving works again.
  store.removeUnreadableCopy(store.listUnreadableCopies()[0]);
  store.updateDay('2026-11-21', (d) => { d.applications = 2; });
  assert.equal(JSON.parse(memory.get('day-tracker')).days['2026-11-21'].applications, 2);
  assert.equal(store.getSaveError(), null);
});

test('if the stored data cannot be read at all, nothing is saved over it', async () => {
  reset(JSON.stringify({ schemaVersion: 1, settings: {}, days: { '2026-11-20': { mode: 'normal' } } }));
  const kept = memory.get('day-tracker');
  const realGet = globalThis.localStorage.getItem;
  globalThis.localStorage.getItem = () => { throw new Error('The operation is insecure.'); };
  try {
    const store = await loadStore();
    store.getData();
    globalThis.localStorage.getItem = realGet; // storage works again later in the session
    store.updateDay('2026-11-21', (d) => { d.applications = 1; });
    assert.equal(memory.get('day-tracker'), kept);
    assert.ok(store.getSaveError());
  } finally {
    globalThis.localStorage.getItem = realGet;
  }
});

test('removing the held copy a second time, while saving still fails, keeps the marks made since', async () => {
  reset('{"schemaVersion":1,"days":');
  refuse = (key) => key.startsWith('day-tracker:unreadable:');
  const store = await loadStore();
  store.updateDay('2026-11-21', (d) => { d.applications = 3; }); // only in memory: nothing is saved yet
  const [copy] = store.listUnreadableCopies();
  refuse = () => true; // storage full: the save after removing the copy is refused too
  store.removeUnreadableCopy(copy);
  store.removeUnreadableCopy(copy); // the banner was not drawn again, so the user taps once more
  assert.equal(store.getData().days['2026-11-21']?.applications, 3);
  refuse = () => false;
  store.updateDay('2026-11-21', (d) => { d.note = 'дальше'; });
  assert.equal(JSON.parse(memory.get('day-tracker')).days['2026-11-21'].applications, 3);
});

test('removing the held copy when storage cannot be read at that moment keeps the marks made since', async () => {
  reset('{"schemaVersion":1,"days":');
  refuse = (key) => key.startsWith('day-tracker:unreadable:');
  const store = await loadStore();
  store.updateDay('2026-11-21', (d) => { d.applications = 3; });
  const [copy] = store.listUnreadableCopies();
  const { getItem } = localStorage;
  localStorage.getItem = () => { throw Object.assign(new Error('blocked'), { name: 'SecurityError' }); };
  try {
    store.removeUnreadableCopy(copy);
  } finally {
    localStorage.getItem = getItem;
  }
  assert.equal(store.getData().days['2026-11-21']?.applications, 3);
});
