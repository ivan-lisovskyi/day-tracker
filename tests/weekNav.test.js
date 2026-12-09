// Which week the Week screen shows: the arrows, «‹ Неделя» back from a day, and a new week beginning
// while the app is open (it can stay open overnight).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as page from './helpers/fakeBrowser.js';

const store = await import('../js/state/store.js');
const time = await import('../js/logic/time.js');
const { formatWeekRange } = await import('../js/logic/exportText.js');

const boundary = store.getData().settings.dayBoundary;
const [hours, minutes] = boundary.split(':').map(Number);
const thisMonday = time.weekStart(time.dayKeyFor(new Date(), boundary));
const lastMonday = time.addDays(thisMonday, -7);
const nextMonday = time.addDays(thisMonday, 7);
const sunday = time.addDays(thisMonday, 6);
store.update((data) => { data.settings.trackingSince = time.addDays(thisMonday, -14); }); // every day here can be opened

/** A moment `extra` minutes into the day `key` (a day begins at the day boundary, not at midnight). */
function at(key, extra) {
  const date = time.keyToLocalDate(key);
  date.setHours(hours, minutes + extra, 0, 0);
  return date.getTime();
}
const range = (monday) => new RegExp(formatWeekRange(monday, time.addDays(monday, 6)));
const anotherTabSaves = () => page.otherTabSaves((data) => { data.settings.wakeToleranceMin += 1; });

let copies = 0;
const freshWeek = () => import(`../js/ui/week.js?nav=${copies++}`);

test('«‹ Неделя» comes back to the week the day was opened from, even after a new week began', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at(sunday, 60) });
  const week = await freshWeek();
  const root = page.screen();
  const leave = week.render(root);
  const saturday = time.addDays(thisMonday, 5);
  page.find(root, (node) => node.tag === 'a' && node.attrs.href === `#day/${saturday}`).listeners.click[0]();
  leave(); // the day opens
  t.mock.timers.setTime(at(nextMonday, 60)); // the day screen stayed open into Monday
  const back = page.screen();
  const leaveAgain = week.render(back);
  assert.match(page.weekLabel(back), range(thisMonday));
  leaveAgain();
});

test('a week chosen with the arrows stays on screen when a new week begins', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at(sunday, 60) });
  const week = await freshWeek();
  const root = page.screen();
  const leave = week.render(root);
  page.press(root, '‹');
  assert.match(page.weekLabel(root), range(lastMonday));
  t.mock.timers.setTime(at(nextMonday, 60));
  anotherTabSaves(); // the screen is drawn again
  assert.match(page.weekLabel(root), range(lastMonday));
  leave();
});

test('"this week" moves on when a new week begins, without the old week\'s export text', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at(sunday, 60) });
  const week = await freshWeek();
  const root = page.screen();
  const leave = week.render(root);
  await page.press(root, 'Экспорт недели'); // no clipboard here: the text is shown to copy by hand
  const manualCopy = () => page.find(root, (node) => node.tag === 'textarea');
  assert.ok(manualCopy());
  t.mock.timers.setTime(at(nextMonday, 60));
  anotherTabSaves();
  assert.match(page.weekLabel(root), range(nextMonday));
  assert.equal(manualCopy(), null, 'the text to copy was last week\'s');
  leave();
});

test('an export pressed on a screen left open into a new week is shown on the week it copied', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at(sunday, 60) });
  const week = await freshWeek();
  const root = page.screen();
  const leave = week.render(root);
  t.mock.timers.setTime(at(nextMonday, 60)); // nothing drawn since
  await page.press(root, 'Экспорт недели');
  assert.match(page.weekLabel(root), range(thisMonday));
  assert.ok(page.find(root, (node) => node.tag === 'textarea'), 'the text to copy by hand is shown');
  leave();
});

/** A clipboard that stays busy (iOS can hold it behind a prompt) until the test lets the copy finish. */
function busyClipboard(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let finish;
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: () => new Promise((resolve) => { finish = resolve; }) } },
    configurable: true,
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete globalThis.navigator;
  });
  return () => finish();
}

test('a week chosen while the export is still copying stays on screen', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at(sunday, 60) }); // the clipboard's own time limit never runs out here
  const finishCopy = busyClipboard(t);
  const week = await freshWeek();
  const root = page.screen();
  const leave = week.render(root);
  page.press(root, '‹');
  const copying = page.press(root, 'Экспорт недели');
  page.press(root, '‹');
  finishCopy();
  await copying;
  assert.match(page.weekLabel(root), range(time.addDays(lastMonday, -7)));
  leave();
});

test('on a screen left open into a new week, › while the export is copying stays on the new week', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at(sunday, 60) });
  const finishCopy = busyClipboard(t);
  const week = await freshWeek();
  const root = page.screen();
  const leave = week.render(root);
  t.mock.timers.setTime(at(nextMonday, 60)); // nothing drawn since
  const copying = page.press(root, 'Экспорт недели');
  page.press(root, '›');
  assert.match(page.weekLabel(root), range(nextMonday));
  finishCopy();
  await copying;
  assert.match(page.weekLabel(root), range(nextMonday));
  leave();
});
