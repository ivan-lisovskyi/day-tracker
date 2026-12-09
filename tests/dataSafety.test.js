import { test } from 'node:test';
import assert from 'node:assert/strict';

// Guard for the data already on the phone: whatever is fixed in the app, a state saved by 0.15.x must
// load, normalize and save back without losing or rewriting anything.
const memory = new Map();
globalThis.localStorage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
};

const { migrate } = await import('../js/state/schema.js');
const { createDefaultSettings } = await import('../js/state/defaults.js');

/** A realistic state as 0.15.x saves it after a few weeks of use, with every field the app writes. */
function savedState() {
  const defaults = createDefaultSettings();
  return {
    schemaVersion: 1,
    settings: {
      ...defaults,
      wakeTarget: '08:30',
      wakeToleranceMin: 20,
      bedTarget: '00:30',
      lateBedThreshold: '01:30',
      drivingTravelMin: 25,
      weeklyApplicationsGoal: 7,
      workoutDays: [2, 4, 6],
      workoutMode: 'weekly',
      workoutsPerWeek: 4,
      workout: { ...defaults.workout, title: 'Гиря 16 кг', durationMin: 25 },
      blocks: [
        ...defaults.blocks.slice(0, 3),
        {
          id: 'block-x1', title: 'Английский', group: 'Блок 3', kind: 'focus', start: '17:00', end: '18:00',
          movable: true, tasks: [{ id: 'task-x1', title: 'Анки 20 мин' }],
        },
        ...defaults.blocks.slice(3),
      ],
      shutdownFrom: '22:00',
      trackingSince: '2026-11-20',
      lastBackupAt: '2026-11-30T21:05',
      backupReminderDismissedAt: '2026-12-01T10:00',
    },
    days: {
      '2026-11-20': {
        mode: 'normal',
        done: { 'no-phone': true, cbr: true, walk: true },
        minimum: { cbr10: true, code15: false },
        applications: 2,
        drivingLesson: null,
        note: 'Норм день',
        wakeAt: '2026-11-20T09:10',
        bedAt: '2026-11-21T01:20',
        closedAt: '2026-11-20T23:40',
        focus: 'Отправить 2 отклика',
        checkin: { sleep: 4, energy: 3 },
        skipped: { 'cs2-cutoff': true },
        workoutChoice: 'stretch',
        minimumSuggestionDismissed: true,
      },
      '2026-11-21': {
        mode: 'minimum',
        done: {},
        minimum: { cbr10: false, code15: true },
        applications: 0,
        drivingLesson: { start: '14:00', end: '15:30' },
        note: '',
        ownTasks: [
          { id: 'own-mk1abc', title: 'Банк', time: '14:00' },
          { id: 'own-mk2def', title: 'Купить хлеб', time: null },
        ],
      },
      '2026-11-22': {
        mode: 'sick',
        done: {},
        minimum: { cbr10: false, code15: false },
        applications: 0,
        drivingLesson: null,
        note: 'Температура',
      },
      '2099-01-01': {
        mode: 'normal',
        done: {},
        minimum: { cbr10: false, code15: false },
        applications: 0,
        drivingLesson: null,
        note: '',
        planOnly: true,
        focus: 'Подготовиться',
        ownTasks: [{ id: 'own-mk3ghi', title: 'Почта', time: null }],
      },
    },
  };
}

test('a state saved by 0.15.x loads back exactly as it was', () => {
  const saved = savedState();
  assert.deepEqual(migrate(saved), saved);
});

test('fields this version does not know about are kept, not dropped', () => {
  const saved = savedState();
  saved.settings.futureSetting = { on: true };
  saved.days['2026-11-20'].futureField = [1, 2];
  const loaded = migrate(saved);
  assert.deepEqual(loaded.settings.futureSetting, { on: true });
  assert.deepEqual(loaded.days['2026-11-20'].futureField, [1, 2]);
});

test('the store reads a saved state and writes it back unchanged, apart from the day being edited', async () => {
  const saved = savedState();
  memory.set('day-tracker', JSON.stringify(saved));
  const store = await import('../js/state/store.js');
  assert.deepEqual(store.getData(), saved);

  store.updateDay('2026-11-21', (d) => { d.applications = 1; });
  const written = JSON.parse(memory.get('day-tracker'));
  assert.equal(written.days['2026-11-21'].applications, 1);
  written.days['2026-11-21'].applications = 0;
  assert.deepEqual(written, saved);
});
