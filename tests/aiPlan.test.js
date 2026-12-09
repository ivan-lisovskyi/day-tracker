import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyProposal, buildPlanContext, describeProposal, MAX_PROPOSALS, replaceReviewWarning, reviewAgreement, reviewChangedWarning, revertAll,
  revertProposal, sanitizeProposals,
} from '../js/logic/aiPlan.js';
import { createDefaultSettings } from '../js/state/defaults.js';

const proposal = (fields) => ({ target: null, blockId: null, value: null, start: null, end: null, reason: 'потому что', ...fields });

test('the plan sent to the model: goals and blocks, nothing private', () => {
  const settings = createDefaultSettings();
  settings.lastBackupAt = '2026-11-20T10:00';
  const plan = buildPlanContext(settings);

  assert.equal(plan.wakeTarget, '09:00');
  assert.equal(plan.workoutsPerWeek, null); // fixed-weekday mode: nothing to change
  assert.equal('lastBackupAt' in plan, false);
  assert.deepEqual(plan.blocks.find((b) => b.id === 'cbr'), {
    id: 'cbr', title: 'Теория CBR', kind: 'focus', start: '10:30', end: '11:30',
  });
  // The workout block is as long as the longer variant (20 min) and cannot be moved.
  assert.deepEqual(plan.blocks.find((b) => b.id === 'workout'), {
    id: 'workout', title: 'Тренировка', kind: 'workout', start: '09:15', end: '09:35', fixed: true,
  });
  assert.equal('tasks' in plan.blocks[0], false);
});

test('sanitize keeps well-formed proposals, one per target, at most the cap', () => {
  const raw = [
    proposal({ target: 'wakeTarget', value: ' 09:30 ' }),
    proposal({ target: 'wakeTarget', value: '10:00' }), // duplicate target
    proposal({ target: 'deleteEverything', value: '1' }), // unknown target
    'nonsense',
    proposal({ target: 'block', blockId: 'cbr', start: '10:30', end: '11:00' }),
    proposal({ target: 'block', blockId: 'cbr', start: '10:30', end: '11:15' }), // same block again
    proposal({ target: 'block', blockId: 'code', start: '13:30', end: '15:00' }),
    proposal({ target: 'bedTarget', value: '00:30' }),
    proposal({ target: 'shutdownFrom', value: '22:00' }), // over the cap
  ];
  const clean = sanitizeProposals(raw);

  assert.equal(clean.length, MAX_PROPOSALS);
  assert.deepEqual(clean.map((p) => p.blockId ?? p.target), ['wakeTarget', 'cbr', 'code', 'bedTarget']);
  assert.equal(clean[0].value, '09:30');
  assert.deepEqual(sanitizeProposals(null), []);
  assert.deepEqual(sanitizeProposals({ proposals: [] }), []);
});

test('time goals: described as "from → to", rejected when unchanged, malformed or out of order', () => {
  const settings = createDefaultSettings(); // wake 09:00, close 21:00, bed 01:00, late 02:00
  assert.deepEqual(describeProposal(proposal({ target: 'wakeTarget', value: '9:30' }), settings), {
    title: 'Подъём', from: '09:00', to: '09:30', next: '09:30',
  });
  assert.equal(describeProposal(proposal({ target: 'wakeTarget', value: '09:00' }), settings), null); // no change
  assert.equal(describeProposal(proposal({ target: 'wakeTarget', value: '25:00' }), settings), null);
  assert.equal(describeProposal(proposal({ target: 'wakeTarget', value: 'пораньше' }), settings), null);
  assert.equal(describeProposal(proposal({ target: 'wakeTarget', value: '22:00' }), settings), null); // after closing the day
  assert.equal(describeProposal(proposal({ target: 'bedTarget', value: '03:00' }), settings), null); // later than "late"
  assert.equal(describeProposal(proposal({ target: 'bedTarget', value: '00:30' }), settings).to, '00:30');
  assert.equal(describeProposal(proposal({ target: 'lateBedThreshold', value: '00:30' }), settings), null); // before bedtime
});

test('AI cannot put the evening review after bedtime, even across midnight', () => {
  const settings = createDefaultSettings();
  assert.equal(describeProposal(proposal({ target: 'shutdownFrom', value: '01:30' }), settings), null);
  assert.equal(describeProposal(proposal({ target: 'bedTarget', value: '20:00' }), settings), null);
  assert.equal(describeProposal(proposal({ target: 'shutdownFrom', value: '00:30' }), settings).to, '00:30');
});

test('counts: whole numbers in range; workouts per week only with the weekly goal on', () => {
  const settings = createDefaultSettings();
  assert.deepEqual(describeProposal(proposal({ target: 'weeklyApplicationsGoal', value: '3' }), settings), {
    title: 'Отклики в неделю', from: '5', to: '3', next: 3,
  });
  assert.equal(describeProposal(proposal({ target: 'weeklyApplicationsGoal', value: '5' }), settings), null);
  assert.equal(describeProposal(proposal({ target: 'weeklyApplicationsGoal', value: '3.5' }), settings), null);
  assert.equal(describeProposal(proposal({ target: 'weeklyApplicationsGoal', value: '500' }), settings), null);

  assert.equal(describeProposal(proposal({ target: 'workoutsPerWeek', value: '2' }), settings), null);
  settings.workoutMode = 'weekly';
  assert.equal(describeProposal(proposal({ target: 'workoutsPerWeek', value: '2' }), settings).to, '2');
  assert.equal(describeProposal(proposal({ target: 'workoutsPerWeek', value: '0' }), settings), null);
});

test('blocks: can shrink or move into free time, never overlap another block', () => {
  const settings = createDefaultSettings(); // … lunch 12:30–13:30, code 13:30–16:00, free 16:00–19:00 …
  assert.deepEqual(describeProposal(proposal({ target: 'block', blockId: 'code', start: '13:30', end: '15:00' }), settings), {
    title: 'Код', from: '13:30–16:00', to: '13:30–15:00', next: { start: '13:30', end: '15:00' },
  });
  assert.equal(describeProposal(proposal({ target: 'block', blockId: 'code', start: '13:00', end: '15:00' }), settings), null); // into lunch
  assert.equal(describeProposal(proposal({ target: 'block', blockId: 'code', start: '13:30', end: '16:30' }), settings), null); // into free time block
  assert.equal(describeProposal(proposal({ target: 'block', blockId: 'code', start: '13:30', end: '16:00' }), settings), null); // unchanged
  assert.equal(describeProposal(proposal({ target: 'block', blockId: 'code', start: '15:00', end: '14:00' }), settings), null);
  assert.equal(describeProposal(proposal({ target: 'block', blockId: 'nope', start: '10:00', end: '11:00' }), settings), null);
  assert.equal(describeProposal(proposal({ target: 'block', blockId: 'workout', start: '09:20', end: '09:40' }), settings), null); // fixed
  // "Завтрак" ends 10:30 and the workout before it takes 09:15–09:35: moving breakfast earlier is fine up to 09:35.
  assert.equal(describeProposal(proposal({ target: 'block', blockId: 'breakfast', start: '09:35', end: '10:30' }), settings).to, '09:35–10:30');
  assert.equal(describeProposal(proposal({ target: 'block', blockId: 'breakfast', start: '09:30', end: '10:30' }), settings), null);
  // A marker ("Отбой 01:00") stays a point in time.
  assert.equal(describeProposal(proposal({ target: 'block', blockId: 'bedtime', start: '00:45', end: '00:45' }), settings), null); // inside "Телефон на зарядку"
  assert.equal(describeProposal(proposal({ target: 'block', blockId: 'bedtime', start: '01:15', end: '01:15' }), settings).to, '01:15');
  assert.equal(describeProposal(proposal({ target: 'block', blockId: 'bedtime', start: '01:00', end: '01:30' }), settings), null);
});

test('apply changes exactly one thing and revert puts it back', () => {
  const settings = createDefaultSettings();
  const before = structuredClone(settings);

  const goal = applyProposal(settings, proposal({ target: 'weeklyApplicationsGoal', value: '3' }));
  const block = applyProposal(settings, proposal({ target: 'block', blockId: 'code', start: '14:00', end: '15:30' }));
  assert.equal(settings.weeklyApplicationsGoal, 3);
  assert.deepEqual(
    [settings.blocks.find((b) => b.id === 'code').start, settings.blocks.find((b) => b.id === 'code').end],
    ['14:00', '15:30'],
  );

  // A proposal that no longer fits changes nothing.
  assert.equal(applyProposal(settings, proposal({ target: 'weeklyApplicationsGoal', value: '3' })), null);
  assert.equal(applyProposal(settings, proposal({ target: 'block', blockId: 'jobs', start: '11:30', end: '14:30' })), null);

  revertProposal(settings, block);
  revertProposal(settings, goal);
  assert.deepEqual(settings, before);
});

test('accepting one proposal can make another one stale', () => {
  const settings = createDefaultSettings();
  const longerCbr = proposal({ target: 'block', blockId: 'cbr', start: '10:30', end: '12:00' }); // needs jobs to move first
  assert.equal(describeProposal(longerCbr, settings), null);

  applyProposal(settings, proposal({ target: 'block', blockId: 'jobs', start: '12:00', end: '12:30' }));
  assert.equal(describeProposal(longerCbr, settings).to, '10:30–12:00');
});

test('undo leaves alone a setting that was changed by hand after the proposal was accepted', () => {
  const settings = createDefaultSettings();
  const goal = applyProposal(settings, proposal({ target: 'weeklyApplicationsGoal', value: '3' }));
  settings.weeklyApplicationsGoal = 7; // changed in settings later
  assert.equal(revertProposal(settings, goal), false);
  assert.equal(settings.weeklyApplicationsGoal, 7);

  const block = applyProposal(settings, proposal({ target: 'block', blockId: 'code', start: '14:00', end: '15:30' }));
  settings.blocks.find((b) => b.id === 'code').end = '16:00';
  assert.equal(revertProposal(settings, block), false);
  assert.deepEqual(['14:00', '16:00'], [settings.blocks.find((b) => b.id === 'code').start, settings.blocks.find((b) => b.id === 'code').end]);
});

test('undo does not break the order of the day or make blocks overlap', () => {
  const settings = createDefaultSettings();
  const bed = applyProposal(settings, proposal({ target: 'bedTarget', value: '01:30' }));
  settings.shutdownFrom = '01:15'; // fits before 01:30, but not before the old 01:00
  assert.equal(revertProposal(settings, bed), false);
  assert.equal(settings.bedTarget, '01:30');

  const jobs = applyProposal(settings, proposal({ target: 'block', blockId: 'jobs', start: '12:00', end: '12:30' }));
  settings.blocks.find((b) => b.id === 'cbr').end = '12:00'; // took the freed half hour by hand
  assert.equal(revertProposal(settings, jobs), false);
  assert.equal(settings.blocks.find((b) => b.id === 'jobs').start, '12:00');
});

test('undo still works for changes accepted before it checked them (saved without the applied value)', () => {
  const settings = createDefaultSettings();
  const before = structuredClone(settings);
  const goal = applyProposal(settings, proposal({ target: 'weeklyApplicationsGoal', value: '3' }));
  delete goal.applied;
  assert.equal(revertProposal(settings, goal), true);
  assert.deepEqual(settings, before);
});

test('undo refuses a damaged undo record and leaves the plan as it is', () => {
  const settings = createDefaultSettings();
  const before = structuredClone(settings);
  const damaged = [
    {},
    { target: 'constructor', previous: 'x' },
    { target: 'dayBoundary', previous: '00:00' }, // a setting the AI never changes
    { target: 'block', blockId: 'code' }, // no old place to go back to
    { target: 'block', blockId: 'code', previous: 'x' },
    // The right fields, with values that do not belong there:
    { target: 'weeklyApplicationsGoal', previous: 'много' },
    { target: 'workoutsPerWeek', previous: 0 },
    { target: 'wakeTarget', previous: 'утром' },
    { target: 'wakeTarget', previous: '23:59', planAfter: {} }, // and 23:59 does not fit the day now
    { target: 'block', blockId: 'code', previous: { start: 'утром' } },
    { target: 'block', blockId: 'code', previous: { start: '10:00', end: 5 } },
    { target: 'block', blockId: 'code', previous: { start: '10:00' }, applied: null },
    { target: 'block', blockId: 'code', previous: { start: '12:00', end: '13:00' }, planAfter: { blocks: 'x' } }, // clashes now
  ];
  for (const undo of damaged) {
    assert.doesNotThrow(() => revertProposal(settings, undo), JSON.stringify(undo));
    assert.equal(revertProposal(settings, undo), false, JSON.stringify(undo));
    assert.deepEqual(settings, before, JSON.stringify(undo));
  }
});

test('undo takes back every kind of change after the review was stored and read back', () => {
  for (const change of [
    proposal({ target: 'wakeTarget', value: '08:30' }),
    proposal({ target: 'weeklyApplicationsGoal', value: '2' }),
    proposal({ target: 'workoutsPerWeek', value: '4' }),
    proposal({ target: 'block', blockId: 'jobs', start: '12:00', end: '12:30' }),
  ]) {
    const settings = { ...createDefaultSettings(), workoutMode: 'weekly' }; // the count of workouts is asked only then
    const before = structuredClone(settings);
    const undo = JSON.parse(JSON.stringify(applyProposal(settings, change))); // as kept in localStorage
    assert.notDeepEqual(settings, before, change.target);
    assert.equal(revertProposal(settings, undo), true, change.target);
    assert.deepEqual(settings, before, change.target);
  }
});

test('undo of several changes works in whatever order they depend on each other', () => {
  const settings = createDefaultSettings();
  const before = structuredClone(settings);
  const jobs = proposal({ target: 'block', blockId: 'jobs', start: '12:00', end: '12:30' });
  const cbr = proposal({ target: 'block', blockId: 'cbr', start: '10:30', end: '12:00' }); // fits only after jobs moved
  const jobsUndo = applyProposal(settings, jobs);
  const cbrUndo = applyProposal(settings, cbr);
  // Listed jobs first, cbr second: jobs cannot go back while cbr is still long.
  const { reverted, kept } = revertAll(settings, [jobsUndo, cbrUndo]);
  assert.deepEqual(kept, []);
  assert.equal(reverted.length, 2);
  assert.deepEqual(settings, before);
});

test('a target named like a built-in object key is not a setting', () => {
  const settings = createDefaultSettings();
  for (const target of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.deepEqual(sanitizeProposals([{ target, value: '07:00', reason: 'x' }]), [], target);
    assert.equal(describeProposal({ target, value: '07:00' }, settings), null, target); // and no throw
  }
});

test('undo puts back a plan that already had a clash before the change was accepted', () => {
  const roundTrip = (undo) => JSON.parse(JSON.stringify(undo)); // undo records are kept in localStorage

  // A workout made longer by hand runs into breakfast; the AI moves breakfast later.
  const settings = createDefaultSettings();
  settings.workout.durationMin = 40;
  const before = structuredClone(settings);
  const breakfast = roundTrip(applyProposal(settings, proposal({ target: 'block', blockId: 'breakfast', start: '10:00', end: '10:30' })));
  assert.equal(revertProposal(settings, breakfast), true);
  assert.deepEqual(settings, before);

  // "Закрытие дня" set after bedtime by hand; the AI moves it back before bed.
  const times = createDefaultSettings();
  times.shutdownFrom = '01:30';
  const shutdown = roundTrip(applyProposal(times, proposal({ target: 'shutdownFrom', value: '00:30' })));
  assert.equal(revertProposal(times, shutdown), true);
  assert.equal(times.shutdownFrom, '01:30');
});

test('undo still refuses a clash that is new since the change was accepted', () => {
  const settings = createDefaultSettings();
  settings.workout.durationMin = 40; // already runs into breakfast: that clash may come back
  const breakfast = applyProposal(settings, proposal({ target: 'block', blockId: 'breakfast', start: '10:00', end: '10:30' }));
  const old = breakfast.previous;
  // Later a new block is put by hand where breakfast used to be.
  settings.blocks.push({ ...settings.blocks.find((b) => b.id === 'breakfast'), id: 'reading', title: 'Чтение', ...old });
  assert.equal(revertProposal(settings, breakfast), false);
  assert.equal(settings.blocks.find((b) => b.id === 'breakfast').start, '10:00');
});

test('a new review asks first when it would replace another week\'s review that still matters', () => {
  const saved = (...statuses) => ({ weekStart: '2026-11-23', review: 'Текст', proposals: statuses.map((status) => ({ status })) });

  assert.equal(replaceReviewWarning(null, '2026-11-30'), null); // nothing saved
  assert.equal(replaceReviewWarning(saved('accepted'), '2026-11-23'), null); // same week: its card is shown instead
  assert.equal(replaceReviewWarning(saved('rejected', 'kept'), '2026-11-30'), null); // all decided, no undo left
  assert.equal(replaceReviewWarning({ weekStart: '2026-11-23', proposals: [null, 'x'] }, '2026-11-30'), null); // damaged entries

  const withUndo = replaceReviewWarning(saved('accepted', 'pending'), '2026-11-30');
  assert.match(withUndo, /23\.11/);
  assert.match(withUndo, /Вернуть как было/);

  const undecided = replaceReviewWarning(saved('pending'), '2026-11-30');
  assert.match(undecided, /23\.11/);
  assert.doesNotMatch(undecided, /Вернуть как было/);
});

test('the question names everything that would go, and only what is shown', () => {
  const settings = createDefaultSettings();
  const shown = proposal({ target: 'wakeTarget', value: '08:30' });
  const hidden = proposal({ target: 'block', blockId: 'no-such-block', start: '10:00', end: '11:00' }); // does not fit: not shown
  const saved = (...proposals) => ({ weekStart: '2026-11-23', review: 'Текст', proposals });

  const both = replaceReviewWarning(saved({ ...shown, status: 'accepted' }, { ...shown, status: 'pending' }), '2026-11-30', settings);
  assert.match(both, /Вернуть как было/);
  assert.match(both, /Нерешённые/);

  // Undecided but hidden proposals are not "lost": the user never saw them.
  assert.equal(replaceReviewWarning(saved({ ...hidden, status: 'pending' }), '2026-11-30', settings), null);
  assert.match(replaceReviewWarning(saved({ ...shown, status: 'pending' }), '2026-11-30', settings), /Нерешённые/);

  // A damaged week start never shows up as "undefined".
  const damaged = replaceReviewWarning({ weekStart: 'abc', proposals: [{ status: 'accepted' }] }, '2026-11-30');
  assert.doesNotMatch(damaged, /undefined/);
  assert.match(damaged, /Новый разбор заменит/);
});

test('if the saved review changed while Claude was answering, the user is asked again', () => {
  const settings = createDefaultSettings();
  const shown = proposal({ target: 'wakeTarget', value: '08:30' });
  const pending = { weekStart: '2026-11-23', review: 'Текст', proposals: [{ ...shown, status: 'pending' }] };
  const accepted = { ...pending, proposals: [{ ...shown, status: 'accepted' }] };
  const agree = (saved, weekStart, s = settings) => reviewAgreement(saved, weekStart, s);

  // Unchanged: the first answer stands (and with nothing saved there was nothing to answer).
  assert.equal(reviewChangedWarning(agree(pending, '2026-11-30'), pending, settings), null);
  assert.equal(reviewChangedWarning(agree(null, '2026-11-30'), null, settings), null);
  // Accepted something in the meantime: ask again, now about the undo.
  assert.match(reviewChangedWarning(agree(pending, '2026-11-30'), accepted, settings), /Вернуть как было/);
  // A review saved in the meantime by another request (another tab), even for this same week: ask too.
  assert.match(reviewChangedWarning(agree(null, '2026-11-30'), accepted, settings), /Вернуть как было/);
  assert.match(reviewChangedWarning(agree(null, '2026-11-23'), accepted, settings), /Вернуть как было/);
  // Changed, but nothing left to lose (closed, or every proposal rejected): no question.
  assert.equal(reviewChangedWarning(agree(pending, '2026-11-30'), null, settings), null);
  assert.equal(reviewChangedWarning(agree(pending, '2026-11-30'), { ...pending, proposals: [{ ...shown, status: 'rejected' }] }, settings), null);

  // A proposal hidden when the user said yes (no change: the wake target already was 08:30) shows up
  // after the target is changed back by hand while Claude answers: the review text is the same, ask.
  const before = { ...settings, wakeTarget: '08:30' };
  const agreed = agree(pending, '2026-11-30', before);
  assert.equal(agreed.warning, null);
  assert.match(reviewChangedWarning(agreed, pending, settings), /Нерешённые/);
});

test('the second question compares what is at stake, not the wording', () => {
  const settings = createDefaultSettings(); // wake 09:00, bed 01:00
  const wake = proposal({ target: 'wakeTarget', value: '08:30' });
  const bed = proposal({ target: 'bedTarget', value: '00:30' });
  const saved = { weekStart: '2026-11-23', review: 'Текст', proposals: [{ ...wake, status: 'pending' }, { ...bed, status: 'pending' }] };

  // At "yes" the wake proposal was shown and the bed one hidden (bed already was 00:30). While
  // Claude answers, bed is set back to 01:00: the bed proposal shows up too. The wording of the
  // question is the same ("undecided ones will go"), but more is at stake now: ask.
  const agreedHiddenBed = reviewAgreement(saved, '2026-11-30', { ...settings, bedTarget: '00:30' });
  assert.match(agreedHiddenBed.warning, /Нерешённые/);
  assert.match(reviewChangedWarning(agreedHiddenBed, saved, settings), /Нерешённые/);

  // Less at stake than agreed (one of two rejected, or one hidden by a settings change): no question.
  const agreedBoth = reviewAgreement(saved, '2026-11-30', settings);
  const oneRejected = { ...saved, proposals: [{ ...wake, status: 'rejected' }, { ...bed, status: 'pending' }] };
  assert.equal(reviewChangedWarning(agreedBoth, oneRejected, settings), null);
  assert.equal(reviewChangedWarning(agreedBoth, saved, { ...settings, wakeTarget: '08:30' }), null);

  // Accepted, then «Вернуть как было» while waiting, done as the Week screen does it and stored as
  // JSON in between: back to what was agreed, no question.
  const draft = structuredClone(settings);
  const session = JSON.parse(JSON.stringify(saved));
  const target = session.proposals[0];
  const shownBefore = describeProposal(target, draft);
  const undo = applyProposal(draft, target);
  Object.assign(target, { status: 'accepted', undo, shown: { title: shownBefore.title, from: shownBefore.from, to: shownBefore.to } });
  const accepting = JSON.parse(JSON.stringify(session));
  assert.match(reviewChangedWarning(agreedBoth, accepting, draft), /Вернуть как было/);
  const back = accepting.proposals[0];
  assert.deepEqual(revertAll(draft, [back.undo]).reverted.length, 1);
  back.status = 'pending';
  delete back.undo;
  delete back.shown;
  const undone = JSON.parse(JSON.stringify(accepting));
  assert.equal(draft.wakeTarget, settings.wakeTarget);
  assert.equal(reviewChangedWarning(agreedBoth, undone, draft), null);

  // The same proposals in another review (another tab saved a new one): that is new, ask.
  const other = { ...saved, review: 'Другой текст' };
  assert.match(reviewChangedWarning(agreedBoth, other, settings), /Нерешённые/);
});

test('a proposal with an unknown status is shown with buttons, so it counts as undecided', () => {
  const settings = createDefaultSettings();
  const odd = { weekStart: '2026-11-23', review: 'Текст', proposals: [{ ...proposal({ target: 'wakeTarget', value: '08:30' }), status: 'странный' }] };
  assert.match(replaceReviewWarning(odd, '2026-11-30', settings), /Нерешённые/);
});
