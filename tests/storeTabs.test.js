import { test } from 'node:test';
import assert from 'node:assert/strict';

// Two tabs of the app share localStorage. When one saves, the browser tells the others with a
// "storage" event; each case loads its own fresh copy of store.js (a different query string).
const memory = new Map();
globalThis.localStorage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
  key: (index) => [...memory.keys()][index] ?? null,
  get length() { return memory.size; },
};
let storageListeners = [];
globalThis.addEventListener = (type, fn) => { if (type === 'storage') storageListeners.push(fn); };

let fresh = 0;
async function loadStore() {
  storageListeners = [];
  return import(`../js/state/store.js?tabs=${fresh += 1}`);
}
const { dayKeyFor } = await import('../js/logic/time.js');

/** What another tab does: saves its own data, and the browser tells this tab. */
function otherTabSaves(change) {
  const data = JSON.parse(memory.get('day-tracker'));
  change(data);
  const text = JSON.stringify(data);
  memory.set('day-tracker', text);
  for (const listener of storageListeners) listener({ key: 'day-tracker', newValue: text, storageArea: localStorage });
}

test('a change saved in another tab is taken in, not written over by this tab', async () => {
  memory.clear();
  const store = await loadStore();
  const today = dayKeyFor(new Date(), store.getData().settings.dayBoundary);
  store.updateDay(today, (day) => { day.note = 'отсюда'; });
  let redrawn = 0;
  store.subscribe(() => { redrawn += 1; });

  otherTabSaves((data) => {
    data.settings.wakeTarget = '08:30';
    data.days[today].applications = 3;
  });
  assert.equal(store.getData().settings.wakeTarget, '08:30');
  assert.equal(redrawn, 1);

  store.updateDay(today, (day) => { day.note = 'снова отсюда'; }); // this tab saves next
  const saved = JSON.parse(memory.get('day-tracker'));
  assert.equal(saved.settings.wakeTarget, '08:30');
  assert.equal(saved.days[today].applications, 3);
  assert.equal(saved.days[today].note, 'снова отсюда');
});

test('data saved by a newer version in another tab is never written over by this tab', async () => {
  memory.clear();
  const store = await loadStore();
  store.update((data) => { data.settings.wakeTarget = '07:00'; });

  // At once: the browser hands the error to the app, which shows "update the app".
  assert.throws(() => otherTabSaves((data) => { data.schemaVersion = 99; }), { code: 'newer-version' });
  const newer = memory.get('day-tracker');
  assert.throws(() => store.update((data) => { data.settings.wakeTarget = '06:00'; }), { code: 'newer-version' });
  assert.equal(memory.get('day-tracker'), newer);
});

test('other keys, and a storage cleared elsewhere, leave this tab as it is', async () => {
  memory.clear();
  const store = await loadStore();
  store.update((data) => { data.settings.wakeTarget = '07:00'; });
  for (const listener of storageListeners) {
    listener({ key: 'day-tracker:ai-plan', newValue: '{}', storageArea: localStorage });
    listener({ key: null, newValue: null, storageArea: localStorage });
  }
  assert.equal(store.getData().settings.wakeTarget, '07:00');
});

test('a restore from the error screen does not write over data a newer version saved in another tab', async () => {
  memory.clear();
  const store = await loadStore();
  store.update((data) => { data.settings.wakeTarget = '07:00'; }); // loaded, and no screen subscribed: the error screen
  // The browser hands the error to the app, which then shows "update the app".
  assert.throws(() => otherTabSaves((data) => { data.schemaVersion = 99; }), { code: 'newer-version' });
  const newer = memory.get('day-tracker');
  const { createInitialData } = await import('../js/state/schema.js');
  assert.equal(store.replaceAll(createInitialData()), false); // «Восстановить из бэкапа…»
  assert.equal(memory.get('day-tracker'), newer);
});

test('removing an unreadable copy held in memory does not write over what another tab saved meanwhile', async () => {
  memory.clear();
  memory.set('day-tracker', '{broken');
  const { setItem } = localStorage;
  localStorage.setItem = (key, value) => { // no room to keep the unreadable data aside
    if (key.startsWith('day-tracker:unreadable:')) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
    setItem(key, value);
  };
  const store = await loadStore();
  store.getData();
  localStorage.setItem = setItem;
  const [copy] = store.listUnreadableCopies();
  assert.equal(copy.key, null, 'the copy is held in memory');

  const { createInitialData } = await import('../js/state/schema.js');
  const other = createInitialData();
  other.settings.wakeTarget = '08:30';
  const text = JSON.stringify(other);
  memory.set('day-tracker', text);
  for (const listener of storageListeners) listener({ key: 'day-tracker', newValue: text, storageArea: localStorage });

  store.removeUnreadableCopy(copy); // after saving it to a file
  assert.equal(JSON.parse(memory.get('day-tracker')).settings.wakeTarget, '08:30');
  assert.equal(store.getData().settings.wakeTarget, '08:30');
});

test('stored data emptied elsewhere is not taken in: this tab keeps its data and saves it back', async () => {
  memory.clear();
  const store = await loadStore();
  store.update((data) => { data.settings.wakeTarget = '07:00'; });
  memory.set('day-tracker', ''); // not something the app writes: this tab's copy is the only one left
  for (const listener of storageListeners) listener({ key: 'day-tracker', newValue: '', storageArea: localStorage });
  assert.equal(store.getData().settings.wakeTarget, '07:00');
  store.update((data) => { data.settings.bedTarget = '00:30'; });
  assert.equal(JSON.parse(memory.get('day-tracker')).settings.wakeTarget, '07:00');
});

test('an entry removed elsewhere before this tab reads it does not replace this tab\'s data', async () => {
  memory.clear();
  const store = await loadStore();
  store.update((data) => { data.settings.wakeTarget = '07:00'; });
  const text = memory.get('day-tracker');
  memory.delete('day-tracker'); // another tab saved, then the entry was removed before this tab handled it
  for (const listener of storageListeners) listener({ key: 'day-tracker', newValue: text, storageArea: localStorage });
  assert.equal(store.getData().settings.wakeTarget, '07:00');
  store.update((data) => { data.settings.bedTarget = '00:30'; });
  assert.equal(JSON.parse(memory.get('day-tracker')).settings.wakeTarget, '07:00');
});
