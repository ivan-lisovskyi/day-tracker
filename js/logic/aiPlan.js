/**
 * "Подстроить план с ИИ": what is sent to the server and what may come back.
 *
 * The model only proposes; this module decides what a proposal means and whether it is
 * acceptable. Every proposal is checked against the current settings before it is shown and
 * again before it is applied, so a broken or stale proposal can never change the plan.
 * Pure functions, no network and no storage.
 */
import { formatMinutes, isRealDateKey, toDayMinutes } from './time.js';

export const MAX_PROPOSALS = 4;
const MIN_BLOCK_MINUTES = 5;

const TIME_TARGETS = {
  wakeTarget: 'Подъём',
  bedTarget: 'Отбой',
  lateBedThreshold: '«Поздно лёг» — позже',
  shutdownFrom: 'Закрытие дня — с',
};

const COUNT_TARGETS = {
  weeklyApplicationsGoal: { title: 'Отклики в неделю', min: 0, max: 50 },
  workoutsPerWeek: { title: 'Тренировок в неделю', min: 1, max: 7 },
};

/** Blocks whose length comes from elsewhere (workout settings), so the model may not move them. */
const isFixedBlock = (block) => block.kind === 'workout';

// ---------- request ----------

/** The part of the settings the model sees and may propose to change. */
export function buildPlanContext(settings) {
  return {
    dayBoundary: settings.dayBoundary,
    wakeTarget: settings.wakeTarget,
    wakeToleranceMin: settings.wakeToleranceMin,
    bedTarget: settings.bedTarget,
    lateBedThreshold: settings.lateBedThreshold,
    shutdownFrom: settings.shutdownFrom,
    weeklyApplicationsGoal: settings.weeklyApplicationsGoal,
    workoutMode: settings.workoutMode,
    workoutsPerWeek: settings.workoutMode === 'weekly' ? settings.workoutsPerWeek : null,
    blocks: settings.blocks.map((block) => {
      const [start, end] = blockSpan(block, settings);
      return {
        id: block.id,
        title: block.title,
        kind: block.kind,
        start: formatMinutes(start),
        end: formatMinutes(end),
        ...(isFixedBlock(block) ? { fixed: true } : {}),
      };
    }),
  };
}

// ---------- response ----------

/**
 * Keeps only well-formed proposals from a server reply: known fields with the right types,
 * one per target (or per block), at most MAX_PROPOSALS. Whether a proposal fits the current
 * plan is a separate question: describeProposal.
 */
export function sanitizeProposals(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const result = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
    const proposal = {
      target: text(item.target),
      blockId: text(item.blockId),
      value: text(item.value),
      start: text(item.start),
      end: text(item.end),
      reason: text(item.reason) ?? '',
    };
    const key = proposal.target === 'block' ? `block:${proposal.blockId}` : proposal.target;
    if (!key || seen.has(key)) continue;
    if (!(proposal.target === 'block' || Object.hasOwn(TIME_TARGETS, proposal.target) || Object.hasOwn(COUNT_TARGETS, proposal.target))) continue;
    seen.add(key);
    result.push(proposal);
    if (result.length === MAX_PROPOSALS) break;
  }
  return result;
}

/**
 * What a proposal would change in these settings: { title, from, to, next }, or null when it
 * does not fit (unknown block, bad value, no change, breaks the order of the day, overlaps).
 * `next` is the normalized new value: a string, a number, or { start, end } for a block.
 */
export function describeProposal(proposal, settings) {
  const { target } = proposal;
  const boundary = settings.dayBoundary;

  if (Object.hasOwn(TIME_TARGETS, target)) {
    const next = normalizeTime(proposal.value);
    if (!next || next === settings[target]) return null;
    if (!isDayOrderValid({ ...settings, [target]: next }, target)) return null;
    return { title: TIME_TARGETS[target], from: settings[target], to: next, next };
  }

  if (Object.hasOwn(COUNT_TARGETS, target)) {
    if (target === 'workoutsPerWeek' && settings.workoutMode !== 'weekly') return null;
    const { title, min, max } = COUNT_TARGETS[target];
    if (!/^\d{1,3}$/.test(proposal.value ?? '')) return null;
    const next = Number(proposal.value);
    if (next < min || next > max || next === settings[target]) return null;
    return { title, from: String(settings[target]), to: String(next), next };
  }

  if (target === 'block') {
    const block = settings.blocks.find((item) => item.id === proposal.blockId);
    if (!block || isFixedBlock(block)) return null;
    const start = normalizeTime(proposal.start);
    const end = normalizeTime(proposal.end);
    if (!start || !end) return null;

    const [oldStart, oldEnd] = blockSpan(block, settings);
    const newStart = toDayMinutes(start, boundary);
    const newEnd = toDayMinutes(end, boundary);
    const isMarker = oldStart === oldEnd; // a point in time such as "Отбой 01:00"
    if (isMarker ? newEnd !== newStart : newEnd - newStart < MIN_BLOCK_MINUTES) return null;
    if (newStart === oldStart && newEnd === oldEnd) return null;

    const overlaps = settings.blocks.some((other) => {
      if (other.id === block.id) return false;
      const [otherStart, otherEnd] = blockSpan(other, settings);
      return otherStart < otherEnd && newStart < otherEnd && otherStart < newEnd;
    });
    if (overlaps) return null;

    return {
      title: block.title,
      from: spanLabel(oldStart, oldEnd),
      to: spanLabel(newStart, newEnd),
      next: { start, end },
    };
  }

  return null;
}

/**
 * Applies a proposal to a settings draft. Returns what is needed to undo it, or null when the
 * proposal no longer fits (then nothing is changed). The undo record also keeps the plan as it was
 * right after the change (`planAfter`), so undo can tell a clash that was already there before
 * the change from one that appeared later.
 */
export function applyProposal(settings, proposal) {
  const described = describeProposal(proposal, settings);
  if (!described) return null;

  if (proposal.target === 'block') {
    const block = settings.blocks.find((item) => item.id === proposal.blockId);
    const undo = {
      target: 'block', blockId: block.id, previous: { start: block.start, end: block.end }, applied: described.next,
    };
    block.start = described.next.start;
    block.end = described.next.end;
    return { ...undo, planAfter: planShape(settings) };
  }

  const undo = { target: proposal.target, previous: settings[proposal.target], applied: described.next };
  settings[proposal.target] = described.next;
  return { ...undo, planAfter: planShape(settings) };
}

/**
 * Puts back what applyProposal changed. Returns false and changes nothing when that is no longer
 * safe: the setting was changed again since (or the block deleted), or the old value would now
 * break the order of the day or overlap another block in a way it would not have right after the
 * change. A clash that was already there before the change comes back with it: that is "как было".
 * Undo records saved without `applied` / `planAfter` are checked strictly.
 */
export function revertProposal(settings, undo) {
  // A damaged record (it is read back from storage) undoes nothing rather than write junk into the plan.
  if (!isUndoRecord(undo)) return false;
  const known = Object.hasOwn(undo, 'applied');
  if (undo.target === 'block') {
    const block = settings.blocks.find((item) => item.id === undo.blockId);
    if (!block) return false;
    if (known && (block.start !== undo.applied.start || block.end !== undo.applied.end)) return false;
    const clashesNow = blockClashes(settings, block.id, undo.previous);
    const planAfter = usablePlanAfter(undo);
    const clashedBefore = new Set(planAfter ? blockClashes(planAfter, block.id, undo.previous) : []);
    if (clashesNow.some((id) => !clashedBefore.has(id))) return false;
    block.start = undo.previous.start;
    if (undo.previous.end === undefined) delete block.end;
    else block.end = undo.previous.end;
    return true;
  }
  if (known && settings[undo.target] !== undo.applied) return false;
  if (Object.hasOwn(TIME_TARGETS, undo.target)) {
    const fitsNow = isDayOrderValid({ ...settings, [undo.target]: undo.previous }, undo.target);
    // Did not fit right after the change either: the day was already out of order before it.
    const planAfter = usablePlanAfter(undo);
    const alreadyOff = planAfter !== null && !isDayOrderValid({ ...planAfter, [undo.target]: undo.previous }, undo.target);
    if (!fitsNow && !alreadyOff) return false;
  }
  settings[undo.target] = undo.previous;
  return true;
}

/**
 * Undoes several accepted changes. One may only fit back after another (a block can return to its
 * old place only once its neighbour has), so it goes round until nothing more can be undone.
 * Returns the undo records that were reverted (in that order) and those that had to stay.
 */
export function revertAll(settings, undos) {
  const reverted = [];
  let left = [...undos];
  let progress = true;
  while (left.length > 0 && progress) {
    progress = false;
    left = left.filter((undo) => {
      if (!revertProposal(settings, undo)) return true;
      reverted.push(undo);
      progress = true;
      return false;
    });
  }
  return { reverted, kept: left };
}

/** Statuses the review card shows without buttons; any other proposal still waits for a decision. */
const DECIDED = new Set(['accepted', 'rejected', 'kept']);

/**
 * Only one review is kept. Asking for one on another week replaces it: returns the question to ask
 * first, or null when nothing that matters would go (nothing saved, the same week, or every
 * proposal there already decided and nothing left to undo). With `settings`, undecided proposals
 * that no longer fit the plan (and so are not shown) do not count.
 */
export function replaceReviewWarning(saved, weekStart, settings = null) {
  if (!saved || saved.weekStart === weekStart) return null;
  return lossWarning(saved, settings);
}

/**
 * What the user agrees to when answering the question: the question, and what exactly it puts at
 * stake (nothing when there was no question).
 */
export function reviewAgreement(saved, weekStart, settings = null) {
  const warning = replaceReviewWarning(saved, weekStart, settings);
  return { warning, stakes: warning ? lossStakes(saved, settings) : [] };
}

/**
 * Claude answers in a few seconds to a minute, and meanwhile the saved review can change (a
 * proposal accepted, a hidden one fitting again after a settings change, or one saved by another
 * tab, even for the same week). Returns the question to ask again before replacing it, or null
 * when nothing would be lost beyond what the user already agreed to.
 */
export function reviewChangedWarning(agreed, current, settings = null) {
  const now = lossWarning(current, settings);
  if (!now) return null;
  return lossStakes(current, settings).every((stake) => agreed.stakes.includes(stake)) ? null : now;
}

/**
 * What replacing this review would lose, one entry per proposal: an accepted one (its undo goes)
 * or an undecided one that is shown. Each entry names the review, the proposal and which of the two.
 */
function lossStakes(saved, settings) {
  if (!saved || !Array.isArray(saved.proposals)) return [];
  return saved.proposals.flatMap((proposal, index) => {
    if (!proposal || typeof proposal !== 'object') return [];
    const kind = proposal.status === 'accepted' ? 'accepted' : isWaiting(proposal, settings) ? 'pending' : null;
    if (!kind) return [];
    const what = { ...proposal }; // the proposal itself, without what the card adds as it is decided
    delete what.status;
    delete what.undo;
    delete what.shown;
    return [JSON.stringify([saved.weekStart, saved.review, index, kind, what])];
  });
}

/** Undecided (any status the card shows with buttons) and, with `settings`, fitting the plan. */
function isWaiting(proposal, settings) {
  return !DECIDED.has(proposal.status) && (!settings || Boolean(describeProposal(proposal, settings)));
}

/** The question about what replacing this review would lose, whatever its week; null when nothing. */
function lossWarning(saved, settings) {
  if (!saved) return null;
  const proposals = Array.isArray(saved.proposals) ? saved.proposals : [];
  const accepted = proposals.some((proposal) => proposal?.status === 'accepted');
  const pending = proposals.some((proposal) => proposal && typeof proposal === 'object' && isWaiting(proposal, settings));
  if (!accepted && !pending) return null;
  let which = 'сохранённый разбор';
  if (isRealDateKey(saved.weekStart)) {
    const [, month, day] = saved.weekStart.split('-');
    which = `разбор недели с ${day}.${month}`;
  }
  return [
    `Новый разбор заменит ${which}.`,
    accepted && 'Принятые там изменения останутся в плане, но вернуть их кнопкой «Вернуть как было» будет уже нельзя.',
    pending && 'Нерешённые предложения оттуда пропадут.',
    'Продолжить?',
  ].filter(Boolean).join(' ');
}

// ---------- internals ----------

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isTimeText = (value) => typeof value === 'string' && normalizeTime(value) !== null;

/** Values the plan may hold for each count the AI changes: the same rules as loading stored data. */
const COUNT_RANGES = { weeklyApplicationsGoal: [0, Infinity], workoutsPerWeek: [1, 7] };

/**
 * An undo record of a change this module makes: a known setting with a value it may hold, or a
 * block with its old place (and, if saved, the place the change gave it).
 */
function isUndoRecord(undo) {
  if (!isRecord(undo)) return false;
  if (undo.target === 'block') {
    const { previous } = undo;
    return isRecord(previous) && isTimeText(previous.start) && (previous.end === undefined || isTimeText(previous.end))
      && (!Object.hasOwn(undo, 'applied') || isRecord(undo.applied));
  }
  if (typeof undo.target !== 'string') return false;
  if (Object.hasOwn(TIME_TARGETS, undo.target)) return isTimeText(undo.previous);
  if (!Object.hasOwn(COUNT_RANGES, undo.target)) return false;
  const [min, max] = COUNT_RANGES[undo.target];
  return Number.isInteger(undo.previous) && undo.previous >= min && undo.previous <= max;
}

/** The record's plan right after the change (see planShape), or null if it has none or it is damaged. */
function usablePlanAfter(undo) {
  const plan = undo.planAfter;
  if (!isRecord(plan) || !isTimeText(plan.dayBoundary) || !isRecord(plan.workout) || !Array.isArray(plan.blocks)) return null;
  if (!Object.keys(TIME_TARGETS).every((key) => isTimeText(plan[key]))) return null;
  const placed = (block) => isRecord(block) && isTimeText(block.start) && (block.end === undefined || isTimeText(block.end));
  return plan.blocks.every(placed) ? plan : null;
}

/** "9:5" is not a time; "09:05" and "9:05" are. Returns "HH:MM" or null. */
function normalizeTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value ?? '');
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

/** The day must still read wake → close the day → bed → "late", around the changed time. */
function isDayOrderValid(settings, changed) {
  const at = (key) => toDayMinutes(settings[key], settings.dayBoundary);
  const checks = {
    wakeTarget: () => at('wakeTarget') < at('bedTarget') && at('wakeTarget') < at('shutdownFrom'),
    bedTarget: () => at('wakeTarget') < at('bedTarget') && at('shutdownFrom') <= at('bedTarget')
      && at('bedTarget') <= at('lateBedThreshold'),
    lateBedThreshold: () => at('bedTarget') <= at('lateBedThreshold'),
    shutdownFrom: () => at('wakeTarget') < at('shutdownFrom') && at('shutdownFrom') <= at('bedTarget'),
  };
  return checks[changed]();
}

/** The parts of the plan that decide clashes, small enough to keep in an undo record. */
function planShape(settings) {
  return {
    dayBoundary: settings.dayBoundary,
    workout: { durationMin: settings.workout.durationMin, restDurationMin: settings.workout.restDurationMin },
    ...Object.fromEntries(Object.keys(TIME_TARGETS).map((key) => [key, settings[key]])),
    blocks: settings.blocks.map(({ id, kind, start, end }) => ({ id, kind, start, end })),
  };
}

/** Ids of the blocks that block `blockId`, put at `place` ({ start, end }), would overlap in this plan. */
function blockClashes(plan, blockId, place) {
  const self = plan.blocks.find((item) => item.id === blockId);
  if (!self) return [];
  const [start, end] = blockSpan({ ...self, start: place.start, end: place.end }, plan);
  return plan.blocks.filter((other) => {
    if (other.id === blockId) return false;
    const [otherStart, otherEnd] = blockSpan(other, plan);
    return otherStart < otherEnd && start < otherEnd && otherStart < end;
  }).map((other) => other.id);
}

/** Start and end of a template block in day minutes; a workout block is as long as the longer variant. */
function blockSpan(block, settings) {
  const start = toDayMinutes(block.start, settings.dayBoundary);
  if (isFixedBlock(block)) {
    return [start, start + Math.max(settings.workout.durationMin, settings.workout.restDurationMin)];
  }
  return [start, Math.max(start, toDayMinutes(block.end ?? block.start, settings.dayBoundary))];
}

const spanLabel = (start, end) => (start === end ? formatMinutes(start) : `${formatMinutes(start)}–${formatMinutes(end)}`);
