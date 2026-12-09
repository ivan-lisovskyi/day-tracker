// The "Разбор недели с ИИ" card of the Week screen, drawn in node with a fake page. Nothing is sent:
// every fetch waits until the test settles it.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as page from './helpers/fakeBrowser.js';

const SESSION_KEY = 'day-tracker:ai-plan';
page.memory.set('day-tracker:ai', JSON.stringify({ endpoint: 'https://ai.example.invalid', accessCode: 'test-code' }));

const store = await import('../js/state/store.js');
const time = await import('../js/logic/time.js');
const ai = await import('../js/state/aiConfig.js');
const { formatWeekRange } = await import('../js/logic/exportText.js');

const todayKey = time.dayKeyFor(new Date(), store.getData().settings.dayBoundary);
const thisMonday = time.weekStart(todayKey);
const lastMonday = time.addDays(thisMonday, -7);
// A record this week and last week, so both weeks' buttons are on.
store.updateDay(todayKey, (day) => { day.note = 'тест'; });
store.updateDay(time.addDays(lastMonday, 2), (day) => { day.note = 'тест'; });
const initialSettings = structuredClone(store.getData().settings);

const wake = { target: 'wakeTarget', blockId: null, value: '08:30', start: null, end: null, reason: 'Причина' };
const bed = { target: 'bedTarget', blockId: null, value: '00:30', start: null, end: null, reason: 'Причина' };
const goal = { target: 'weeklyApplicationsGoal', blockId: null, value: '2', start: null, end: null, reason: 'Причина' };
const review = (weekStart, text, proposals) => ({ weekStart, review: text, model: null, proposals });
const saveRaw = (session) => page.memory.set(SESSION_KEY, JSON.stringify(session));
const saved = () => JSON.parse(page.memory.get(SESSION_KEY) ?? 'null');
const NOT_SAVED = /Не удалось сохранить разбор/;

let copies = 0;
/** A fresh copy of the Week screen module: its request state starts clean in every test. */
const freshWeek = () => import(`../js/ui/week.js?copy=${copies++}`);

/** Asks Claude from the button on screen and lets the request fail with no connection. */
async function askAndFail(root, { before = () => {} } = {}) {
  const asking = page.press(root, 'Подстроить план с ИИ');
  before();
  page.fetches.at(-1).reject(new TypeError('Load failed'));
  await asking;
  await page.settle();
}

beforeEach(() => {
  page.reset();
  ai.savePlanSession(null); // also forgets a review kept only in memory when storage was full
  store.update((draft) => { draft.settings = structuredClone(initialSettings); });
});

test('a damaged saved review does not break the Week screen', async () => {
  const shown = { title: 'Подъём', from: '09:00', to: '08:30' };
  const damaged = {
    'an empty entry': [null, { ...wake, status: 'pending' }],
    'a list in place of a proposal': [[1, 2], { ...wake, status: 'pending' }],
    'accepted, but nothing to show it with': [{ ...wake, status: 'accepted' }],
    'accepted, but nothing to undo it with': [{ ...wake, status: 'accepted', shown }],
    'kept, but nothing to show it with': [{ ...wake, status: 'kept' }],
  };
  for (const [name, proposals] of Object.entries(damaged)) {
    saveRaw(review(thisMonday, 'Текст', proposals));
    const week = await freshWeek();
    const root = page.screen();
    let leave = () => {};
    assert.doesNotThrow(() => { leave = week.render(root); }, name);
    assert.match(page.aiCard(root), /Текст/, name);
    // The note about «Осталось» rows comes only with such a row on screen.
    assert.equal(/Что помечено «Осталось»/.test(page.aiCard(root)), /Осталось(?!»)/.test(page.aiCard(root)), name);
    if (page.hasButton(root, 'Вернуть как было')) assert.doesNotThrow(() => page.press(root, 'Вернуть как было'), name);
    // The proposal after a damaged entry still works: it changes the plan it says it changes.
    if (page.hasButton(root, 'Принять')) {
      page.press(root, 'Принять');
      assert.equal(store.getData().settings.wakeTarget, '08:30', name);
      store.update((draft) => { draft.settings = structuredClone(initialSettings); });
    }
    leave();
  }
  // An accepted change that cannot be undone is not offered for undoing.
  saveRaw(review(thisMonday, 'Текст', damaged['accepted, but nothing to undo it with']));
  const week = await freshWeek();
  const root = page.screen();
  const leave = week.render(root);
  assert.equal(page.hasButton(root, 'Вернуть как было'), false);
  leave();
});

test('a saved review that is not text is not shown as "[object Object]"', async () => {
  saveRaw({ weekStart: thisMonday, review: { not: 'text' }, proposals: [{ ...wake, reason: { not: 'text' } }] });
  const week = await freshWeek();
  const root = page.screen();
  const leave = week.render(root);
  assert.match(page.aiCard(root), /08:30/, 'the proposal is shown');
  assert.doesNotMatch(page.aiCard(root), /object Object/);
  leave();
});

test('an error the user has not seen yet is not dropped by working on another review', async () => {
  for (const action of ['Отклонить', 'Закрыть разбор']) {
    saveRaw(review(lastMonday, 'Прошлая', [{ ...wake, status: 'pending' }, { ...bed, status: 'pending' }]));
    const week = await freshWeek();
    const root = page.screen();
    const leave = week.render(root);
    // Asked on this week ("yes" to the question), then off to last week's review while Claude answers.
    await askAndFail(root, { before: () => page.press(root, '‹') });
    assert.equal(page.alertText(root), '', action); // the error is about this week, not shown here
    page.press(root, action);
    page.press(root, '›');
    assert.match(page.alertText(root), /Нет связи/, action);
    leave();
  }
});

test('an error is dropped once the user has seen it and left the Week tab', async () => {
  const week = await freshWeek();
  let root = page.screen();
  let leave = week.render(root);
  await askAndFail(root);
  assert.match(page.alertText(root), /Нет связи/); // seen
  leave(); // to «Сегодня»…
  root = page.screen();
  leave = week.render(root); // …and back
  assert.equal(page.alertText(root), '');
  leave();
});

test('an error not seen yet stays when the user leaves the Week tab', async () => {
  // About another week: asked on this week, the request failed while last week was on screen.
  let week = await freshWeek();
  let root = page.screen();
  let leave = week.render(root);
  await askAndFail(root, { before: () => page.press(root, '‹') });
  leave();
  root = page.screen();
  leave = week.render(root); // the Week tab opens on this week again
  assert.match(page.alertText(root), /Нет связи/);
  leave();

  // Ended while another tab was on screen.
  week = await freshWeek();
  root = page.screen();
  leave = week.render(root);
  await askAndFail(root, { before: () => leave() });
  root = page.screen();
  leave = week.render(root);
  assert.match(page.alertText(root), /Нет связи/);
  leave();
});

test('a card drawn before another tab replaced the review does not act on the new one', async () => {
  for (const action of ['Принять', 'Отклонить', 'Закрыть разбор']) {
    saveRaw(review(thisMonday, 'Эта', [{ ...wake, status: 'pending' }]));
    const week = await freshWeek();
    const root = page.screen();
    const leave = week.render(root);
    const other = review(thisMonday, 'Из другой вкладки', [{ ...goal, status: 'pending' }]);
    saveRaw(other); // another tab saved a new review; this card still shows the old one
    page.press(root, action);
    assert.deepEqual(saved(), other, action);
    assert.equal(store.getData().settings.weeklyApplicationsGoal, initialSettings.weeklyApplicationsGoal, action);
    assert.equal(store.getData().settings.wakeTarget, initialSettings.wakeTarget, action);
    assert.match(page.aiCard(root), /Из другой вкладки/, action); // now shows the review as it is
    leave();
  }
});

test('while Claude answers, the button says which week it is busy with', async () => {
  const week = await freshWeek();
  const root = page.screen();
  const leave = week.render(root);
  const asking = page.press(root, 'Подстроить план с ИИ');
  assert.equal(page.hasButton(root, 'Claude разбирает неделю…'), true);
  page.press(root, '‹');
  assert.equal(page.hasButton(root, 'Claude разбирает другую неделю…'), true);
  page.fetches[0].reject(new TypeError('Load failed'));
  await asking;
  leave();
});

test('the review buttons work one after another in the same tab', async () => {
  saveRaw(review(thisMonday, 'Эта', [{ ...wake, status: 'pending' }, { ...goal, status: 'pending' }]));
  const week = await freshWeek();
  const root = page.screen();
  const leave = week.render(root);
  page.press(root, 'Принять'); // Подъём
  assert.equal(store.getData().settings.wakeTarget, '08:30');
  page.press(root, 'Отклонить'); // Отклики
  assert.deepEqual(saved().proposals.map((proposal) => proposal.status), ['accepted', 'rejected']);
  page.press(root, 'Вернуть как было');
  assert.equal(store.getData().settings.wakeTarget, initialSettings.wakeTarget);
  assert.deepEqual(saved().proposals.map((proposal) => proposal.status), ['pending', 'rejected']);
  page.press(root, 'Закрыть разбор');
  assert.equal(saved(), null);
  assert.equal(page.hasButton(root, 'Подстроить план с ИИ'), true);
  leave();
});

test('a review that cannot be stored is kept while the app is open, and the user is told', async () => {
  const week = await freshWeek();
  const root = page.screen();
  const leave = week.render(root);
  page.refuseWrites((key) => key === SESSION_KEY); // storage full for the review
  const asking = page.press(root, 'Подстроить план с ИИ');
  page.fetches[0].resolve(page.reply({ review: 'Новый разбор', proposals: [wake] }));
  await asking;
  await page.settle();
  assert.match(page.aiCard(root), /Новый разбор/);
  assert.match(page.alertText(root), NOT_SAVED);

  // Accepting still works, and so does undoing it, as long as the app stays open; the notice stays.
  page.press(root, 'Принять');
  assert.equal(store.getData().settings.wakeTarget, '08:30');
  assert.match(page.aiCard(root), /Принято/);
  assert.match(page.alertText(root), NOT_SAVED);
  page.press(root, 'Вернуть как было');
  assert.equal(store.getData().settings.wakeTarget, initialSettings.wakeTarget);
  assert.match(page.alertText(root), NOT_SAVED);

  // Once storage takes it again, the notice goes.
  page.refuseWrites(() => false);
  page.press(root, 'Принять');
  assert.equal(saved().review, 'Новый разбор');
  assert.doesNotMatch(page.alertText(root), NOT_SAVED);
  leave();
});

test('the week arrows move from the week on screen, even after the day changed under it', async (t) => {
  const boundary = store.getData().settings.dayBoundary;
  const [hours, minutes] = boundary.split(':').map(Number);
  const sunday = time.addDays(thisMonday, 6);
  const at = (key, extraMinutes) => {
    const date = time.keyToLocalDate(key);
    date.setHours(hours, minutes + extraMinutes, 0, 0);
    return date.getTime();
  };
  t.mock.timers.enable({ apis: ['Date'], now: at(sunday, 60) }); // Sunday, an hour into the day
  const week = await freshWeek();
  const root = page.screen();
  const leave = week.render(root);
  assert.match(page.weekLabel(root), new RegExp(formatWeekRange(thisMonday, sunday)));
  t.mock.timers.setTime(at(time.addDays(sunday, 1), 60)); // the screen stayed on into Monday
  page.press(root, '›');
  const next = time.addDays(thisMonday, 7);
  assert.match(page.weekLabel(root), new RegExp(formatWeekRange(next, time.addDays(next, 6))));
  leave();
});
