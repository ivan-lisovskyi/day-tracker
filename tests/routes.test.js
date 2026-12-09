import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute } from '../js/logic/routes.js';

const TODAY = '2026-11-22';

test('tabs open by name; anything unknown opens "Сегодня"', () => {
  assert.deepEqual(parseRoute('#week', TODAY), { name: 'week' });
  assert.deepEqual(parseRoute('#settings', TODAY), { name: 'settings' });
  assert.deepEqual(parseRoute('', TODAY), { name: 'today' });
  assert.deepEqual(parseRoute('#nonsense', TODAY), { name: 'today' });
});

test('an earlier day opens by its date; today and broken dates do not', () => {
  assert.deepEqual(parseRoute('#day/2026-11-21', TODAY), { name: 'day', dayKey: '2026-11-21' });
  assert.deepEqual(parseRoute('#day/2025-12-31', TODAY), { name: 'day', dayKey: '2025-12-31' });
  assert.deepEqual(parseRoute('#day/2026-11-22', TODAY), { name: 'today' }); // today has its own tab
  assert.deepEqual(parseRoute('#day/2026-02-30', TODAY), { name: 'today' });
  assert.deepEqual(parseRoute('#day/21.11.2026', TODAY), { name: 'today' });
  assert.deepEqual(parseRoute('#day', TODAY), { name: 'today' });
});

test('a later day opens its plan', () => {
  assert.deepEqual(parseRoute('#day/2026-11-23', TODAY), { name: 'plan', dayKey: '2026-11-23' });
  assert.deepEqual(parseRoute('#day/2027-03-01', TODAY), { name: 'plan', dayKey: '2027-03-01' });
  assert.deepEqual(parseRoute('#day/2026-11-31', TODAY), { name: 'today' });
});

test('a typed date whose year the screens cannot step around opens "Сегодня"', () => {
  // Date.UTC reads year 50 as 1950, and a week after 9999-12-31 has a five-digit year.
  assert.deepEqual(parseRoute('#day/0050-01-01', TODAY), { name: 'today' });
  assert.deepEqual(parseRoute('#day/0000-01-01', TODAY), { name: 'today' });
  assert.deepEqual(parseRoute('#day/1899-12-31', TODAY), { name: 'today' });
  assert.deepEqual(parseRoute('#day/9999-12-31', TODAY), { name: 'today' });
  assert.deepEqual(parseRoute('#day/1900-01-01', TODAY), { name: 'day', dayKey: '1900-01-01' });
  assert.deepEqual(parseRoute('#day/9998-12-31', TODAY), { name: 'plan', dayKey: '9998-12-31' });
});
