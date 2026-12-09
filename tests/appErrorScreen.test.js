// The whole app on a fake page: data from a newer version arrives from another tab while it is open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as page from './helpers/fakeBrowser.js';

const screenEl = page.screen();
Object.assign(document, {
  getElementById: (id) => (id === 'screen' ? screenEl : id === 'screen-title' ? page.screen() : null),
  querySelectorAll: () => [],
  title: '',
});
globalThis.location = { hash: '#week', origin: 'https://app.example', reload: () => {} };
const timers = [];
globalThis.setInterval = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };

const store = await import('../js/state/store.js');
store.update((data) => { data.settings.wakeTarget = '07:00'; });
await import('../js/app.js');

test('the "needs a newer version" screen stays put instead of being drawn again every 30 s', async () => {
  page.asBrowser(() => page.otherTabSaves((data) => { data.schemaVersion += 1; }));
  assert.match(screenEl.textContent, /Нужна новая версия/);
  const shown = screenEl.children[0];
  const newer = page.memory.get('day-tracker');

  const dayCheck = timers.find((timer) => timer.ms === 30_000);
  page.asBrowser(dayCheck.fn); // what the app does every 30 s and each time it is shown again

  assert.equal(screenEl.children[0], shown, 'the error screen (and any message on it) is kept');
  assert.equal(page.memory.get('day-tracker'), newer, 'the newer data is not touched');
  await page.settle();
});
