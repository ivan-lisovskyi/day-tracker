/**
 * "Сегодня" screen: mode of the day, minimum, sleep, job applications,
 * driving lesson, the timeline with checkboxes and a note.
 *
 * The same screen shows an earlier day (opened from "Неделя"), so a forgotten mark can be
 * fixed later: no "now" card, no evening review and no "now" buttons, everything else editable.
 * A later day opens as "План на день": the main thing, mode, driving lesson, own tasks and the
 * timeline as it will look, with nothing to tick yet.
 *
 * The whole screen re-renders on every data change (it is small), but never while the user is
 * typing in a field (see createRenderer); the current block highlight is refreshed every 30 s.
 */
import { createRenderer, h } from './dom.js';
import { formatDayLabel, formatDuration, formatRange, plural } from './format.js';
import { checkRow, statusRow, taskRow, workoutGoalLine } from './rows.js';
import { forgivenNote } from '../logic/exportText.js';
import { nowBar } from './nowCard.js';
import { weekStrip } from './weekStrip.js';
import { showToast } from './toast.js';
import { ownTasksCard } from './ownTasks.js';
import { finishedBlockIds } from '../logic/dayView.js';
import { checkinCard, checkinSummary, isCheckinEditing } from './checkin.js';
import { shutdownCard, shutdownPrompt } from './shutdown.js';
import * as store from '../state/store.js';
import { createDay } from '../state/schema.js';
import {
  dayKeyFor, formatMinutes, MINUTES_PER_DAY, nowDayMinutes, stampTime, toDayMinutes, toMinutes, toStamp, weekKeys, weekStart,
} from '../logic/time.js';
import { buildDaySchedule, findCurrentBlock } from '../logic/schedule.js';
import {
  bedDayKeyFor, bedStampFor, hasPendingWorkout, isBedOnTime, isWorkoutPlanned, minimumStatus, minimumSuggestionReason,
  plannedWorkout,
  wakeStampFor,
} from '../logic/rules.js';
import { minimumStreak } from '../logic/streaks.js';
import { shouldRemindBackup } from '../logic/backup.js';
import { saveBackup, saveUnreadableCopy } from './backup.js';

export const title = 'Сегодня';

/** A later day can be planned as an ordinary or a "minimum" day; "болею" is not planned ahead. */
const PLAN_MODES = [
  ['normal', 'Обычный'],
  ['minimum', 'Минимум'],
];

const MODES = [
  ['normal', 'Обычный'],
  ['minimum', 'Минимум'],
  ['sick', 'Болею'],
];

const REFRESH_MS = 30_000;

/** Days whose "close the day" form is expanded (tapped open), kept across re-renders. */
const shutdownExpanded = new Set();
/** Days whose folded parts were opened by a tap: finished blocks, a met minimum. */
const finishedShown = new Set();
const minimumShown = new Set();

export function render(root) {
  return renderDay(root, null, buildScreen);
}

/** An earlier day, "2026-11-21": the router checks that it is in the past. */
export function renderPastDay(root, dayKey) {
  return renderDay(root, dayKey, buildPastScreen);
}

/** A later day, to plan it: the router checks that it is in the future. */
export function renderPlanDay(root, dayKey) {
  return renderDay(root, dayKey, buildPlanScreen);
}

function renderDay(root, shownKey, build) {
  const draw = () => {
    const now = new Date();
    const data = store.getData();
    const redraw = () => renderer.request();
    root.replaceChildren(...build(data, shownKey ?? dayKeyFor(now, data.settings.dayBoundary), now, redraw));
  };

  const renderer = createRenderer(root, draw);
  // Every 30 s: refresh the "Сейчас" card and the highlight (postponed while typing).
  const tick = () => renderer.request();

  const onVisible = () => {
    if (document.visibilityState === 'visible') renderer.request(); // back from background: time has passed
  };

  draw();
  const unsubscribe = store.subscribe(renderer.request);
  const timer = setInterval(tick, REFRESH_MS);
  document.addEventListener('visibilitychange', onVisible);

  return () => {
    unsubscribe();
    renderer.dispose();
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

/** Everything the cards need about one day. For a past or a planned day nothing is "now". */
function dayContext(data, dayKey, now, redraw, past, planning = false) {
  const { settings, days } = data;
  const day = days[dayKey] ?? createDay();
  const schedule = buildDaySchedule({
    settings, dayKey, day,
    // A planned day shows its own weekday: a carry-over is decided once the day before is over.
    pendingWorkout: !planning && hasPendingWorkout(dayKey, days, settings),
    workoutPlanned: planning
      ? plannedWorkout(dayKey, days, settings)
      : isWorkoutPlanned(dayKey, days, settings), // knows the weekly goal and the day's choice
  });
  const setExpanded = (open) => {
    if (open) shutdownExpanded.add(dayKey);
    else shutdownExpanded.delete(dayKey);
    redraw();
  };
  return {
    settings, days, dayKey, day, mode: day.mode ?? 'normal', schedule, now, past, planning, redraw,
    nowMinutes: past || planning ? -1 : nowDayMinutes(now, settings.dayBoundary), // -1: no block is current
    edit: (mutator, options) => store.updateDay(dayKey, mutator, options),
    expandShutdown: () => setExpanded(true),
    collapseShutdown: () => setExpanded(false),
  };
}

function buildPastScreen(data, dayKey, now, redraw) {
  const ctx = dayContext(data, dayKey, now, redraw, true);
  const { day, mode } = ctx;
  return [
    saveErrorBanner(),
    h('div', { class: 'past-day' },
      h('a', { class: 'link-btn back-link', href: '#week' }, '‹ Неделя'),
      h('p', { class: 'muted hint' }, 'Можно исправить отметки: серии и сводка недели пересчитаются.'),
    ),
    weekStrip(data, dayKey, dayKeyFor(now, data.settings.dayBoundary)),
    modeCard(ctx), // the date comes first: which day is this
    ownTasksCard(ctx),
    (isCheckinEditing(dayKey) || !day.checkin) && checkinCard(ctx),
    mode !== 'sick' && minimumCard(ctx),
    sleepCard(ctx),
    mode !== 'sick' && applicationsCard(ctx),
    mode !== 'sick' && drivingCard(ctx),
    timelineCard(ctx),
    noteCard(ctx),
    day.closedAt && h('p', { class: 'muted hint past-day__closed' }, `День закрыт в ${stampTime(day.closedAt)}.`),
  ].filter(Boolean);
}

function buildScreen(data, dayKey, now, redraw) {
  const ctx = dayContext(data, dayKey, now, redraw, false);
  const { settings, day, mode, nowMinutes } = ctx;

  // Morning: the check-in waits at the top until done. Evening (from shutdownFrom): a short
  // "time to close the day" prompt appears at the top; the full form opens on tap, so it never
  // hides the "Сейчас" card by itself. Earlier in the day everything about closing the day lives
  // at the bottom of the screen and stays there, so closing or reopening never jumps away.
  const evening = nowMinutes >= toDayMinutes(settings.shutdownFrom, settings.dayBoundary);
  const closed = Boolean(day.closedAt);
  const showCheckin = isCheckinEditing(dayKey) || (!day.checkin && !evening);
  const expanded = shutdownExpanded.has(dayKey);
  const shutdown = () => (closed || expanded ? shutdownCard(ctx) : shutdownPrompt(ctx));

  const nodes = [
    saveErrorBanner(),
    unreadableBanner(redraw),
    backupBanner(data, dayKey),
    !evening && !closed && minimumSuggestionBanner(ctx), // pointless once the day is over
    weekStrip(data, dayKey, dayKey),
    showCheckin && checkinCard(ctx),
    evening && shutdown(),
    modeCard(ctx),
    ownTasksCard(ctx),
    mode !== 'sick' && minimumCard(ctx),
    sleepCard(ctx),
    mode !== 'sick' && applicationsCard(ctx),
    mode !== 'sick' && drivingCard(ctx),
    timelineCard(ctx),
    !evening && (closed || expanded ? shutdownCard(ctx) : noteCard(ctx)),
    !evening && !closed && !expanded && h('button', {
      class: 'btn btn--block btn--ghost', onclick: ctx.expandShutdown,
    }, 'Закрыть день'),
    nowBar(ctx), // last: it sticks to the bottom of the screen above the tabs
  ].filter(Boolean);

  return nodes;
}

function buildPlanScreen(data, dayKey, now, redraw) {
  const ctx = dayContext(data, dayKey, now, redraw, false, true);
  return [
    saveErrorBanner(),
    h('div', { class: 'past-day' },
      h('a', { class: 'link-btn back-link', href: '#week' }, '‹ Неделя'),
      h('p', { class: 'muted hint' }, 'Рутина из настроек добавится сама. Здесь — то, что только на этот день.'),
    ),
    weekStrip(data, dayKey, dayKeyFor(now, data.settings.dayBoundary)),
    planCard(ctx),
    ownTasksCard(ctx, { planning: true }),
    drivingCard(ctx),
    timelineCard(ctx),
  ].filter(Boolean);
}

// ---------- banners ----------

function saveErrorBanner() {
  if (!store.getSaveError()) return null;
  return h('div', { class: 'banner banner--danger', role: 'alert' },
    h('p', {}, 'Не получается сохранить данные. Сделай экспорт бэкапа в настройках.'));
}

let savedCopyKey; // which copy went to a file on this launch: offer to remove that one

/**
 * Stored data that could not be read: the app started fresh, the copy can be saved as a file.
 * One copy at a time, newest first; once it is removed the next one (if any) is offered.
 */
function unreadableBanner(redraw) {
  const copies = store.listUnreadableCopies();
  const [copy] = copies;
  if (!copy) return null;
  const id = copy.key ?? 'memory';
  const saved = savedCopyKey === id;
  const save = async () => {
    if (await saveUnreadableCopy(copy)) {
      savedCopyKey = id;
      redraw();
    }
  };
  const remove = () => {
    if (!window.confirm('Удалить эту нечитаемую копию из телефона? Сохранённый файл останется.')) return;
    store.removeUnreadableCopy(copy);
    savedCopyKey = undefined;
    redraw();
  };
  const when = formatCopyDate(copy.savedAt);
  const more = copies.length > 1 ? ` Отложенных копий: ${copies.length}, это самая новая.` : '';
  return h('div', { class: 'banner banner--danger', role: 'alert' },
    h('p', {}, saved
      ? 'Копия сохранена в файл. Если она больше не нужна в телефоне, её можно удалить.'
      : `${when} сохранённые данные не удалось прочитать, и приложение начало заново. `
        + `Их копия отложена — сохрани её в файл, чтобы данные можно было вернуть.${more}`),
    h('div', { class: 'banner__actions' },
      h('button', { class: 'btn btn--primary', onclick: save }, 'Сохранить'),
      saved && h('button', { class: 'btn', onclick: remove }, 'Удалить копию'),
    ),
  );
}

/** "21.11.2026" for when a copy was kept aside. */
function formatCopyDate(ms) {
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}`;
}

function backupBanner(data, dayKey) {
  if (!shouldRemindBackup(data, dayKey)) return null;
  const later = () => store.update((d) => { d.settings.backupReminderDismissedAt = toStamp(new Date()); });
  return h('div', { class: 'banner banner--warning' },
    h('p', {}, 'Неделя без бэкапа. Данные хранятся только в этом телефоне — сохрани копию в «Файлы».'),
    h('div', { class: 'banner__actions' },
      h('button', { class: 'btn btn--primary', onclick: () => saveBackup() }, 'Сохранить'),
      h('button', { class: 'btn', onclick: later }, 'Позже'),
    ),
  );
}

function minimumSuggestionBanner({ settings, days, dayKey, edit }) {
  const reason = minimumSuggestionReason(dayKey, days, settings);
  if (!reason) return null;
  const why = reason === 'late-bed'
    ? `Вчера лёг позже ${settings.lateBedThreshold}.`
    : 'Сон или энергия сегодня на 2 из 5 и ниже.';
  return h('div', { class: 'banner banner--warning' },
    h('p', {}, `${why} Включить сегодня режим «минимум»?`),
    h('div', { class: 'banner__actions' },
      h('button', { class: 'btn btn--primary', onclick: () => edit((d) => { d.mode = 'minimum'; }) }, 'Включить'),
      h('button', { class: 'btn', onclick: () => edit((d) => { d.minimumSuggestionDismissed = true; }) }, 'Нет, обычный'),
    ),
  );
}

// ---------- mode ----------

function modeCard(ctx) {
  const { dayKey, mode, edit } = ctx;
  return h('section', { class: 'card' },
    h('p', { class: 'day-label' }, formatDayLabel(dayKey)),
    ctx.day.focus && h('p', { class: 'day-focus' }, h('span', { class: 'muted' }, 'Главное: '), ctx.day.focus),
    checkinSummary(ctx),
    h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Режим дня' },
      MODES.map(([value, label]) => h('button', {
        class: 'segmented__item',
        role: 'radio',
        'aria-checked': String(mode === value),
        onclick: () => edit((d) => { d.mode = value; }),
      }, label)),
    ),
    mode === 'minimum' && h('p', { class: 'muted hint' }, 'Плохой день — достаточно минимума. Остальное по желанию.'),
    mode === 'sick' && h('p', { class: 'muted hint' }, ctx.past
      ? 'В этот день отмечается только сон, серии не прерываются.'
      : 'Выздоравливай. Сегодня отмечается только сон, серии не прервутся.'),
  );
}

/** A later day: which day, the one main thing and the mode. */
function planCard({ dayKey, day, mode, edit }) {
  const planned = mode === 'minimum' ? 'minimum' : 'normal';
  return h('section', { class: 'card' },
    h('p', { class: 'day-label' }, formatDayLabel(dayKey)),
    h('label', { class: 'field' },
      h('span', {}, 'Главное (одно дело)'),
      h('input', {
        class: 'input', type: 'text', value: day.focus ?? '', placeholder: 'например, «отправить 2 отклика»',
        onchange: (e) => edit((d) => {
          const value = e.target.value.trim();
          if (value) d.focus = value;
          else delete d.focus;
        }),
      }),
    ),
    h('div', { class: 'segmented segmented--two', role: 'radiogroup', 'aria-label': 'Режим дня' },
      PLAN_MODES.map(([value, label]) => h('button', {
        class: 'segmented__item', role: 'radio', 'aria-checked': String(planned === value),
        onclick: () => edit((d) => { d.mode = value; }),
      }, label))),
    planned === 'minimum' && h('p', { class: 'muted hint' }, 'В этот день достаточно минимума.'),
  );
}

// ---------- minimum ----------

function minimumCard({ settings, days, dayKey, day, mode, edit, past, redraw }) {
  const status = minimumStatus(day, dayKey, settings);
  const doneCount = [status.wake, status.cbr, status.work].filter(Boolean).length;
  const streak = minimumStreak(dayKey, days, settings, { finished: past }); // a past day is over: its miss counts
  const deadline = addMinutes(settings.wakeTarget, settings.wakeToleranceMin);
  const applications = day.applications ?? 0;

  const streakLine = h('p', { class: 'streak' }, `Серия: ${streak.count} ${plural(streak.count, 'день', 'дня', 'дней')}`,
    streak.forgiven > 0 && h('small', { class: 'streak__note' }, forgivenNote(streak.forgiven, ' · ')));
  const toggle = (open) => () => {
    if (open) minimumShown.add(dayKey);
    else minimumShown.delete(dayKey);
    redraw();
  };

  if (status.met && !minimumShown.has(dayKey)) {
    return h('section', { class: 'card card--folded' },
      h('div', { class: 'card__head' },
        h('h2', { class: 'card__title' }, 'Минимум дня'),
        h('span', { class: 'badge badge--success' }, 'Засчитан'),
      ),
      h('div', { class: 'folded-line' }, streakLine,
        h('button', { class: 'link-btn', onclick: toggle(true) }, 'показать')),
    );
  }

  return h('section', { class: `card${mode === 'minimum' ? ' card--accent' : ''}` },
    h('div', { class: 'card__head' },
      h('h2', { class: 'card__title' }, 'Минимум дня'),
      h('span', { class: `badge${status.met ? ' badge--success' : ''}` }, status.met ? 'Засчитан' : `${doneCount} из 3`),
    ),
    statusRow(status.wake, `Подъём до ${deadline}`,
      day.wakeAt ? `встал в ${stampTime(day.wakeAt)}` : 'отметь подъём в блоке «Сон»'),
    checkRow({
      checked: status.cbr,
      disabled: Boolean(day.done?.cbr),
      label: '10 мин теории CBR',
      hint: day.done?.cbr ? 'засчитано: сделан час CBR' : null,
      onChange: (checked) => edit((d) => { d.minimum.cbr10 = checked; }),
    }),
    statusRow(status.work, '1 отклик или 15 мин кода',
      applications > 0 ? `откликов ${past ? 'в этот день' : 'сегодня'}: ${applications}` : 'отклик можно добавить ниже'),
    checkRow({
      checked: Boolean(day.minimum?.code15 || day.done?.code),
      disabled: Boolean(day.done?.code),
      label: '15 мин кода',
      hint: day.done?.code ? 'засчитано: сделан блок кода' : null,
      nested: true,
      onChange: (checked) => edit((d) => { d.minimum.code15 = checked; }),
    }),
    status.met ? h('div', { class: 'folded-line' }, streakLine,
      h('button', { class: 'link-btn', onclick: toggle(false) }, 'свернуть')) : streakLine,
  );
}

// ---------- sleep ----------

function sleepCard({ settings, days, dayKey, day, now, nowMinutes, past }) {
  // Before noon the "Отбой" row is still about last night: after 05:00 the screen already shows the
  // new day, but a bedtime recorded then (the button or a typed "01:30") belongs to the previous
  // one. The button and the field always write to the same day whose value the row shows.
  const bedKey = past ? dayKey : bedDayKeyFor(now);
  const lastNight = bedKey !== dayKey;
  const bedDay = lastNight ? days[bedKey] ?? {} : day;
  const afterMidnight = nowMinutes >= MINUTES_PER_DAY; // 00:00–05:00: nobody wakes up "now" for this day
  const lateBed = !lastNight && Boolean(day.bedAt) && !isBedOnTime(day, dayKey, settings);

  const set = (key, field, stamp) => store.updateDay(key, (d) => {
    if (stamp) d[field] = stamp;
    else delete d[field];
  });

  return h('section', { class: 'card' },
    h('h2', { class: 'card__title' }, 'Сон'),
    timeRow({
      label: 'Подъём',
      value: day.wakeAt ? stampTime(day.wakeAt) : '',
      buttonLabel: 'Проснулся',
      onNow: afterMidnight || past ? null : () => set(dayKey, 'wakeAt', toStamp(new Date())),
      onChange: (value) => set(dayKey, 'wakeAt', value && wakeStampFor(dayKey, value)),
    }),
    timeRow({
      label: 'Отбой',
      value: bedDay.bedAt ? stampTime(bedDay.bedAt) : '',
      buttonLabel: 'Ложусь',
      onNow: past ? null : () => set(bedKey, 'bedAt', toStamp(new Date())),
      onChange: (value) => set(bedKey, 'bedAt', value && bedStampFor(bedKey, value)),
    }),
    lastNight && h('p', { class: 'muted hint' }, 'До 12:00 отбой записывается за прошлую ночь.'),
    lateBed && !past && h('p', { class: 'hint hint--warning' }, `Позже ${settings.bedTarget} — завтра не дави на себя.`),
  );
}

/**
 * Once a time is recorded, the "now" button disappears: a stray tap in the evening must not
 * overwrite the morning wake-up time. The time stays editable in the field.
 */
function timeRow({ label, value, buttonLabel, onNow, onChange }) {
  const id = `time-${label}`;
  return h('div', { class: 'time-row' },
    h('label', { class: 'time-row__label', for: id }, label),
    h('input', {
      id, type: 'time', class: 'input input--time', value,
      onchange: (e) => onChange(e.target.value),
    }),
    value
      ? h('span', { class: 'time-row__done', 'aria-hidden': 'true' }, '✓')
      : onNow ? h('button', { class: 'btn btn--primary', onclick: onNow }, buttonLabel) : h('span'),
  );
}

// ---------- job applications ----------

function applicationsCard({ settings, days, dayKey, day, edit, past }) {
  const today = day.applications ?? 0;
  const goal = settings.weeklyApplicationsGoal;
  const weekTotal = weekKeys(weekStart(dayKey)).reduce((sum, key) => sum + (days[key]?.applications ?? 0), 0);
  const percent = goal > 0 ? Math.min(100, Math.round((weekTotal / goal) * 100)) : 100;

  return h('section', { class: 'card' },
    h('h2', { class: 'card__title' }, 'Отклики на работу'),
    h('div', { class: 'stepper' },
      h('button', {
        class: 'btn stepper__btn', 'aria-label': 'Убрать отклик', disabled: today === 0,
        onclick: () => edit((d) => { d.applications = Math.max(0, (d.applications ?? 0) - 1); }),
      }, '−'),
      h('div', { class: 'stepper__value' }, h('strong', {}, String(today)), h('span', { class: 'muted' }, past ? 'в этот день' : 'сегодня')),
      h('button', {
        class: 'btn btn--primary stepper__btn', 'aria-label': 'Добавить отклик',
        onclick: () => {
          edit((d) => { d.applications = (d.applications ?? 0) + 1; });
          showToast('Отклик добавлен', () => edit((d) => { d.applications = Math.max(0, (d.applications ?? 0) - 1); }));
        },
      }, '+'),
    ),
    h('div', {
      class: 'progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': goal, 'aria-valuenow': weekTotal,
      'aria-label': 'Отклики за неделю',
    }, h('div', { class: `progress__bar${weekTotal >= goal ? ' progress__bar--done' : ''}`, style: `width: ${percent}%` })),
    h('p', { class: 'muted hint' }, `За неделю: ${weekTotal} из ${goal}`),
  );
}

// ---------- driving lesson ----------

function drivingCard({ settings, day, schedule, edit, past, planning }) {
  const lesson = day.drivingLesson;

  if (!lesson) {
    return h('section', { class: 'card' },
      h('h2', { class: 'card__title' }, 'Вождение'),
      h('button', {
        class: 'btn btn--block',
        onclick: () => edit((d) => { d.drivingLesson = planning ? { ...PLANNED_LESSON } : defaultLesson(new Date()); }),
      }, past || planning ? '+ Урок вождения' : '+ Урок вождения сегодня'),
    );
  }

  // Same rule as the schedule: a lesson ending after midnight (23:00–00:30) is fine.
  const invalid = !(toDayMinutes(lesson.end, settings.dayBoundary) > toDayMinutes(lesson.start, settings.dayBoundary));
  // The lesson may be gone by the time the field is left (removed in another tab): then nothing to set.
  const setTime = (field, value) => edit((d) => { if (value && d.drivingLesson) d.drivingLesson[field] = value; });
  const conflicts = schedule.blocks.filter((b) => b.conflict);

  return h('section', { class: 'card' },
    h('h2', { class: 'card__title' }, 'Урок вождения'),
    h('div', { class: 'lesson-times' },
      h('label', { class: 'field' }, h('span', {}, 'Начало'),
        h('input', { type: 'time', class: 'input input--time', value: lesson.start, onchange: (e) => setTime('start', e.target.value) })),
      h('label', { class: 'field' }, h('span', {}, 'Конец'),
        h('input', { type: 'time', class: 'input input--time', value: lesson.end, onchange: (e) => setTime('end', e.target.value) })),
    ),
    invalid && h('p', { class: 'hint hint--warning' }, 'Конец урока должен быть позже начала.'),
    !invalid && h('p', { class: 'muted hint' }, `День перестроен: +${settings.drivingTravelMin} мин на дорогу до и после.`),
    conflicts.length > 0 && h('p', { class: 'hint hint--warning' },
      `Пересекается: ${conflicts.map((b) => b.title).join(', ')}`),
    schedule.unplaced.length > 0 && h('div', { class: 'unplaced' },
      h('p', { class: 'hint hint--warning' }, past ? 'Не поместилось:' : planning ? 'Не поместится:' : 'Не помещается сегодня:'),
      h('ul', {}, schedule.unplaced.map((u) => h('li', {}, `${u.title} — ${formatDuration(u.minutes)}`))),
      // Their tasks are still the day's tasks: they can be done at another time or skipped.
      // A block that only partly fits already shows its checkbox in the timeline.
      !planning && unplacedTasks(schedule).map((task) => taskRow(task, day, edit)),
    ),
    h('button', { class: 'btn btn--block btn--ghost', onclick: () => edit((d) => { d.drivingLesson = null; }) }, 'Убрать урок'),
  );
}

function unplacedTasks(schedule) {
  const placed = new Set(schedule.blocks.flatMap((b) => b.tasks.map((t) => t.id)));
  return schedule.unplaced.flatMap((u) => u.tasks ?? []).filter((t) => !placed.has(t.id));
}

/** A lesson added to a later day: the hour of "now" means nothing there. */
const PLANNED_LESSON = { start: '10:00', end: '11:00' };

function defaultLesson(now) {
  const hour = Math.min(20, Math.max(8, now.getHours() + 1));
  const pad = (n) => String(n).padStart(2, '0');
  return { start: `${pad(hour)}:00`, end: `${pad(hour + 1)}:00` };
}

// ---------- timeline ----------

function timelineCard(ctx) {
  const { dayKey, day, mode, schedule, nowMinutes, past, planning, edit, redraw } = ctx;
  const current = findCurrentBlock(schedule.blocks, nowMinutes);
  const renderedTasks = new Set(); // a block split by a lesson shows its checkbox only once
  const items = schedule.blocks.map((block) => {
    const tasks = block.tasks.filter((t) => !renderedTasks.has(t.id));
    tasks.forEach((t) => renderedTasks.add(t.id));
    return { block, tasks };
  });

  // Blocks that are over and need nothing more fold into one line, so what is left is on top.
  // A planned day shows the timeline as it will look: nothing to tick, nothing folded.
  const finished = planning ? new Set() : finishedBlockIds(items, day, nowMinutes, past);
  const open = finishedShown.has(dayKey);
  const toggle = () => {
    if (open) finishedShown.delete(dayKey);
    else finishedShown.add(dayKey);
    redraw();
  };
  const visible = open ? items : items.filter(({ block }) => !finished.has(block.id));

  return h('section', { class: 'card' },
    h('h2', { class: 'card__title' }, mode === 'sick' ? 'Режим сна' : 'Распорядок'),
    planning && h('p', { class: 'muted hint hint--top' }, 'Так будет выглядеть день. Отмечать — в сам день.'),
    finished.size > 0 && h('button', { class: 'folded-blocks', 'aria-expanded': String(open), onclick: toggle },
      h('span', { class: 'folded-blocks__icon', 'aria-hidden': 'true' }, '✓'),
      h('span', {}, `Сделано: ${finished.size} ${plural(finished.size, 'блок', 'блока', 'блоков')}`),
      h('span', { class: 'folded-blocks__action' }, open ? 'скрыть' : 'показать'),
    ),
    visible.length > 0 && h('ol', { class: 'timeline' },
      visible.map(({ block, tasks }) => blockItem(
        block, planning ? [] : tasks, block === current, day, edit,
        !planning && block.kind === 'workout' && workoutGoalLine(ctx),
        finished.has(block.id),
      )),
    ),
  );
}

function blockItem(block, tasks, isCurrent, day, edit, footer, finished) {
  const classes = ['block', `block--${block.kind}`];
  if (isCurrent) classes.push('is-current');
  if (finished) classes.push('is-finished');
  if (block.start === block.end) classes.push('block--marker');

  const chips = [
    block.group && h('span', { class: 'chip' }, block.group),
    block.kind === 'own' && h('span', { class: 'chip chip--accent' }, 'своё'),
    block.carriedOver && h('span', { class: 'chip chip--accent' }, 'перенесено со вчера'),
    block.moved && h('span', { class: 'chip chip--accent' }, 'перенесено'),
    block.conflict && h('span', { class: 'chip chip--warning' }, 'конфликт с уроком'),
  ].filter(Boolean);

  return h('li', { class: classes.join(' '), 'data-block-id': block.id },
    h('div', { class: 'block__head' },
      h('span', { class: 'block__time' }, formatRange(block.start, block.end)),
      h('span', { class: 'block__title' }, block.title),
      h('span', { class: 'block__now' }, 'сейчас'),
    ),
    chips.length > 0 && h('div', { class: 'block__chips' }, chips),
    block.details && h('p', { class: 'block__details' }, block.details),
    tasks.map((task) => taskRow(task, day, edit)),
    footer,
  );
}

// ---------- note ----------

function noteCard({ day, edit }) {
  return h('section', { class: 'card' },
    h('label', { class: 'card__title', for: 'day-note' }, 'Заметка'),
    h('textarea', {
      id: 'day-note', class: 'input textarea', rows: 3, placeholder: 'Как прошёл день? (необязательно)',
      // Saved on every keystroke without re-rendering, so the keyboard stays open.
      oninput: (e) => edit((d) => { d.note = e.target.value; }, { notify: false }),
    }, day.note ?? ''),
  );
}

function addMinutes(hhmm, add) {
  return formatMinutes(toMinutes(hhmm) + add);
}
