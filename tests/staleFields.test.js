// A field is being edited while another tab saves: this tab takes that save in, but the field's
// change handler was made from the screen as drawn before. What it edits may be gone by then.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as page from './helpers/fakeBrowser.js';

const store = await import('../js/state/store.js');
const time = await import('../js/logic/time.js');
const todayKey = time.dayKeyFor(new Date(), store.getData().settings.dayBoundary);
const stored = () => JSON.parse(page.memory.get('day-tracker'));

test('changing a lesson time the other tab removed does not crash or bring the lesson back', async (t) => {
  store.updateDay(todayKey, (day) => { day.drivingLesson = { start: '14:37', end: '15:37' }; });
  const today = await import('../js/ui/today.js');
  const root = page.screen();
  t.after(today.render(root)); // leaving the screen stops its timer
  const start = page.find(root, (node) => node.tag === 'input' && node.attrs.value === '14:37');
  page.otherTabSaves((data) => { data.days[todayKey].drivingLesson = null; });
  assert.doesNotThrow(() => start.listeners.change[0]({ target: { value: '14:45' } }));
  assert.equal(stored().days[todayKey].drivingLesson, null);
});

test('renaming a routine task the other tab removed does not crash or bring the task back', async (t) => {
  const block = store.getData().settings.blocks.find((item) => item.kind !== 'workout' && item.tasks.length > 0);
  const task = block.tasks[0];
  const settings = await import('../js/ui/settings.js');
  const root = page.screen();
  const leave = settings.render(root);
  t.after(() => leave?.());
  const input = page.find(root, (node) => node.tag === 'input' && node.attrs['aria-label'] === 'Задача' && node.attrs.value === task.title);
  page.otherTabSaves((data) => {
    const same = data.settings.blocks.find((item) => item.id === block.id);
    same.tasks = same.tasks.filter((item) => item.id !== task.id);
  });
  assert.doesNotThrow(() => input.listeners.change[0]({ target: { value: 'Новое имя' } }));
  const after = stored().settings.blocks.find((item) => item.id === block.id);
  assert.equal(after.tasks.some((item) => item.id === task.id), false);
});
