/**
 * "Неделя" screen: weekly summary, days, habits and the text export for Claude.
 * Everything shown here comes from buildWeekStats() — the same JSON stage 2 will send.
 */
import { h } from './dom.js';
import { plural } from './format.js';
import * as store from '../state/store.js';
import { addDays, daysBetween, dayKeyFor, weekStart } from '../logic/time.js';
import { buildWeekStats } from '../logic/weekStats.js';
import { hasPlan } from '../logic/ownTasks.js';
import { forgivenNote, formatDayShort, formatWeekRange, weekToText } from '../logic/exportText.js';
import {
  applyProposal, buildPlanContext, describeProposal, revertAll, reviewAgreement, reviewChangedWarning, sanitizeProposals,
} from '../logic/aiPlan.js';
import { configProblem, requestPlan } from '../aiClient.js';
import { isAiConfigured, isPlanSessionUnsaved, loadPlanSession, savePlanSession } from '../state/aiConfig.js';

export const title = 'Неделя';

const WEEKDAY_LETTERS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

// The week that was on screen when a day was opened from it (its Monday): "‹ Неделя" comes back to it.
let returnWeek = null;

/** Leaving the day for another tab: the "Неделя" tab opens on this week again. */
export function forgetReturnWeek() {
  returnWeek = null;
}

// "Подстроить план с ИИ": the request state outlives a tab switch (the answer takes a few seconds).
// An error names the weeks it is about (`weeks`): it shows only on those weeks' cards.
let aiState = { status: 'idle' }; // { status: 'idle' } | { status: 'loading', week } | { status: 'error', message, weeks }
let redrawWeek = null; // redraw of the Week screen that is on screen now, if any

/**
 * An error is dropped once it has been seen: when the user leaves the week it is shown on, or acts
 * on the review there. One about another week (the request ended while that week was not on screen)
 * waits there until it is seen.
 */
function dropErrorShownOn(weekStart) {
  if (aiState.status === 'error' && aiState.weeks.includes(weekStart)) aiState = { status: 'idle' };
}

export function render(root) {
  // The week on screen, by its Monday. null is "this week", which moves on when a new week begins
  // (the app can stay open on this tab overnight); a week chosen with the arrows stays.
  let chosenWeek = returnWeek === thisWeekMonday() ? null : returnWeek;
  returnWeek = null;
  let exportState = null; // null | { week, status: 'copied' } | { week, status: 'manual', text }
  let weekOnScreen = null; // Monday of the week drawn last
  let aiCardWeek = null; // the week whose AI card is on screen (none on a week that has not begun)

  const draw = () => {
    const data = store.getData();
    const todayKey = dayKeyFor(new Date(), data.settings.dayBoundary);
    const thisMonday = weekStart(todayKey);
    const monday = chosenWeek ?? thisMonday;
    weekOnScreen = monday;
    const stats = buildWeekStats(data, monday, todayKey);
    const nav = navCard(stats, daysBetween(thisMonday, monday) / 7, (delta) => {
      const target = addDays(monday, delta * 7);
      chosenWeek = target === thisWeekMonday() ? null : target;
      exportState = null;
      dropErrorShownOn(aiCardWeek);
      redraw();
    });
    const days = daysCard(stats, data.days, () => { returnWeek = monday; });

    // A week that has not begun: nothing to sum up yet, only its days to plan.
    aiCardWeek = null;
    if (stats.week.start > todayKey) {
      root.replaceChildren(nav, days);
      return;
    }
    aiCardWeek = stats.week.start;

    root.replaceChildren(
      nav,
      summaryCard(stats),
      days,
      habitsCard(stats),
      // What was copied belongs to its week: "this week" may have moved on since. Copied from a screen
      // left open into a new week, the screen stays on the week that was copied, to show the result,
      // unless the user moved to another week while the copy was going on.
      exportCard(stats, exportState?.week === monday ? exportState : null, async () => {
        const result = await copyWeek(stats);
        if (weekOnScreen !== monday) return;
        exportState = { ...result, week: monday };
        chosenWeek = monday === thisWeekMonday() ? chosenWeek : monday;
        redraw();
      }),
      aiCard(stats, data.settings, redraw),
    );
  };

  let active = true; // false once the user leaves this tab (the root element is reused)
  const redraw = () => { if (active) draw(); };
  // The app can stay open on this tab overnight: "today" and "this week" are worked out again.
  const onVisible = () => {
    if (document.visibilityState === 'visible') redraw();
  };
  draw();
  redrawWeek = redraw;
  const unsubscribe = store.subscribe(redraw);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    active = false;
    dropErrorShownOn(aiCardWeek); // left by the tab bar: an error seen here has been read
    if (redrawWeek === redraw) redrawWeek = null;
    unsubscribe();
    document.removeEventListener('visibilitychange', onVisible);
  };
}

// ---------- navigation ----------

/** Monday of this week as of now: the day may have changed since the screen was drawn (the app left open overnight). */
function thisWeekMonday() {
  return weekStart(dayKeyFor(new Date(), store.getData().settings.dayBoundary));
}

const WEEK_NAMES = { '-1': 'прошлая неделя', 0: 'эта неделя', 1: 'следующая неделя' };

/** `weekOffset`: 0 = this week, -1 = last week… */
function navCard(stats, weekOffset, move) {
  return h('section', { class: 'card week-nav' },
    h('button', { class: 'btn week-nav__btn', 'aria-label': 'Предыдущая неделя', onclick: () => move(-1) }, '‹'),
    h('div', { class: 'week-nav__label' },
      h('strong', {}, formatWeekRange(stats.week.start, stats.week.end)),
      h('span', { class: 'muted' }, WEEK_NAMES[weekOffset] ?? ''),
    ),
    h('button', { class: 'btn week-nav__btn', 'aria-label': 'Следующая неделя', onclick: () => move(1) }, '›'),
  );
}

// ---------- summary ----------

/** "2 из 5"; with nothing to count against (no goal, no planned days yet) just the number or a dash. */
const outOf = (done, total) => (total > 0 ? `${done} из ${total}` : done > 0 ? String(done) : '—');

function summaryCard({ totals: t, goals, streaks }) {
  const effectiveDays = t.daysElapsed - t.sickDays;
  const applicationsPercent = goals.weeklyApplications
    ? Math.min(100, Math.round((t.applications / goals.weeklyApplications) * 100))
    : 100;

  return h('section', { class: 'card' },
    h('h2', { class: 'card__title' }, 'Итог'),
    h('div', { class: 'tiles' },
      tile('Минимум дня', outOf(t.minimumMet, effectiveDays), t.sickDays ? `болел: ${t.sickDays}` : null),
      tile('Отклики', outOf(t.applications, goals.weeklyApplications), null,
        h('div', { class: 'progress progress--small' },
          h('div', {
            class: `progress__bar${t.applications >= goals.weeklyApplications ? ' progress__bar--done' : ''}`,
            style: `width: ${applicationsPercent}%`,
          }))),
      tile('Вождение', `${t.drivingLessons} ${plural(t.drivingLessons, 'урок', 'урока', 'уроков')}`),
      tile('Гиря', outOf(t.workoutsDone, t.workoutsPlanned)),
    ),
    h('p', { class: 'week-times' },
      h('span', {}, 'Подъём в среднем ', h('strong', {}, t.averageWake ?? '—')),
      h('span', {}, 'Отбой в среднем ', h('strong', {}, t.averageBed ?? '—')),
    ),
    t.checkins > 0 && h('p', { class: 'week-times' },
      h('span', {}, 'Сон в среднем ', h('strong', {}, `${t.averageSleep}/5`)),
      h('span', {}, 'Энергия ', h('strong', {}, `${t.averageEnergy}/5`)),
    ),
    h('p', { class: 'week-times' }, h('span', {}, 'Дней закрыто вечером ', h('strong', {}, outOf(t.daysClosed, t.daysElapsed)))),
    streaks && h('p', { class: 'streak' },
      `Серия минимума: ${streaks.minimum} ${plural(streaks.minimum, 'день', 'дня', 'дней')}`,
      streaks.forgiven.minimum > 0 && h('small', { class: 'streak__note' }, forgivenNote(streaks.forgiven.minimum, ' · '))),
  );
}

function tile(label, value, hint = null, extra = null) {
  return h('div', { class: 'tile' },
    h('span', { class: 'tile__label' }, label),
    h('strong', { class: 'tile__value' }, value),
    hint && h('span', { class: 'tile__hint' }, hint),
    extra,
  );
}

// ---------- export ----------

function exportCard(stats, state, onCopy) {
  return h('section', { class: 'card' },
    h('button', { class: 'btn btn--primary btn--block', onclick: onCopy },
      state?.status === 'copied' ? 'Скопировано ✓' : 'Экспорт недели'),
    h('p', { class: 'muted hint' },
      state?.status === 'copied'
        ? 'Вставь сводку в чат с Claude для разбора недели.'
        : 'Копирует текстовую сводку недели, чтобы вставить её в чат с Claude.'),
    state?.status === 'manual' && h('div', { class: 'manual-copy' },
      h('p', { class: 'hint hint--warning' }, 'Не получилось скопировать автоматически. Выдели текст и скопируй вручную:'),
      h('textarea', { class: 'input textarea manual-copy__text', rows: 10, readonly: true, onfocus: (e) => e.target.select() }, state.text),
    ),
  );
}

// ---------- AI review ----------

async function askAi(stats) {
  if (aiState.status === 'loading') return; // one request at a time
  const problem = configProblem(); // a wrong address or code: say so before asking anything
  if (problem) {
    aiState = { status: 'error', message: problem, weeks: [stats.week.start] };
    redrawWeek?.();
    return;
  }
  const settings = () => store.getData().settings;
  // What the user agrees to: the question, and what exactly replacing the saved review would lose.
  const agreed = reviewAgreement(loadPlanSession(), stats.week.start, settings());
  if (agreed.warning && !window.confirm(agreed.warning)) return;
  aiState = { status: 'loading', week: stats.week.start };
  redrawWeek?.();
  try {
    const reply = await requestPlan({ stats, plan: buildPlanContext(settings()) });
    // The saved review may have changed while Claude was answering: ask again before replacing it.
    const current = loadPlanSession();
    const again = reviewChangedWarning(agreed, current, settings());
    if (again && !window.confirm(again)) {
      aiState = {
        status: 'error',
        message: 'Новый разбор не сохранён: прежний остался как был.',
        weeks: [stats.week.start, current?.weekStart], // said here and on the review that stayed
      };
      redrawWeek?.();
      return;
    }
    savePlanSession({
      weekStart: stats.week.start,
      review: reply.review,
      model: typeof reply.model === 'string' ? reply.model : null,
      proposals: sanitizeProposals(reply.proposals).map((proposal) => ({ ...proposal, status: 'pending' })),
    });
    aiState = { status: 'idle' };
  } catch (error) {
    aiState = { status: 'error', message: error.message, weeks: [stats.week.start] };
  }
  redrawWeek?.();
}

/**
 * Changes the saved review and redraws; `change` gets the session and may return false to do nothing.
 * `drawn` is the review the card on screen was drawn from (see isStillSaved).
 */
function updateSession(redraw, drawn, change) {
  const session = loadPlanSession();
  if (!isStillSaved(drawn, session) || change(session) === false) {
    redraw();
    return;
  }
  savePlanSession(session);
  dropErrorShownOn(session.weekStart);
  redraw();
}

/**
 * Another tab may have changed or replaced the saved review since the card was drawn (the buttons go
 * by position): then nothing is done, and the card is drawn again as the review is now.
 */
function isStillSaved(drawn, session) {
  return session !== null && JSON.stringify(session) === drawn;
}

function acceptProposal(index, redraw, drawn) {
  updateSession(redraw, drawn, (session) => {
    const proposal = session.proposals[index];
    let shown = null;
    let undo = null;
    store.update((draft) => {
      shown = describeProposal(proposal, draft.settings);
      undo = applyProposal(draft.settings, proposal);
    }, { notify: false });
    if (!undo) return false; // stale: nothing was changed
    Object.assign(proposal, { status: 'accepted', undo, shown: { title: shown.title, from: shown.from, to: shown.to } });
    return true;
  });
}

/**
 * "Вернуть как было": undoes every accepted proposal, newest first; they become pending again.
 * A change that can no longer be undone safely (changed by hand since, or the old value no longer
 * fits) stays as it is and is marked "kept", so the button does not linger doing nothing.
 */
function undoAccepted(redraw, drawn) {
  updateSession(redraw, drawn, (session) => {
    const accepted = session.proposals.filter((proposal) => proposal.status === 'accepted').reverse();
    let reverted = new Set();
    store.update((draft) => {
      reverted = new Set(revertAll(draft.settings, accepted.map((proposal) => proposal.undo)).reverted);
    }, { notify: false });
    for (const proposal of accepted) {
      const wasReverted = reverted.has(proposal.undo);
      delete proposal.undo;
      if (wasReverted) {
        proposal.status = 'pending';
        delete proposal.shown;
      } else {
        proposal.status = 'kept';
      }
    }
  });
}

function aiCard(stats, settings, redraw) {
  const session = loadPlanSession();
  if (session?.weekStart === stats.week.start) return aiReviewCard(session, settings, redraw);

  const loading = aiState.status === 'loading';
  const configured = isAiConfigured();
  const empty = stats.days.every((day) => !day.hasRecord || day.isFuture);
  const hint = !configured
    ? ['Трекер и сводка работают без настройки сервера. Для разбора с ИИ можно ',
      h('a', { href: '#settings', class: 'link' }, 'подключить помощника'), '.']
    : empty
      ? 'В этой неделе пока нет данных для разбора.'
      : 'Отправит итоги этой недели, заметки и чек-ины на твой сервер и в Claude. План изменится, только если ты нажмёшь «Принять».';

  return h('section', { class: 'card' },
    h('h2', { class: 'card__title' }, 'Разбор недели с ИИ'),
    aiError(stats.week.start),
    h('button', {
      class: 'btn btn--block', disabled: loading || !configured || empty, onclick: () => askAi(stats),
    }, !loading ? 'Подстроить план с ИИ'
      : aiState.week === stats.week.start ? 'Claude разбирает неделю…' : 'Claude разбирает другую неделю…'),
    h('p', { class: 'muted hint' }, hint),
  );
}

/** How the last request ended, if that is about this week. */
function aiError(weekStart) {
  if (aiState.status !== 'error' || !aiState.weeks.includes(weekStart)) return null;
  return h('p', { class: 'hint hint--warning hint--top', role: 'alert' }, aiState.message);
}

function aiReviewCard(session, settings, redraw) {
  const drawn = JSON.stringify(session);
  const rows = session.proposals.map((proposal, index) => {
    if (proposal.status === 'rejected') return null;
    if (proposal.status === 'accepted' || proposal.status === 'kept') {
      if (!isShown(proposal.shown)) return null; // a damaged entry: nothing to show it with
      return proposalRow(proposal, proposal.shown, null, proposal.status === 'accepted' ? 'Принято ✓' : 'Осталось');
    }
    const described = describeProposal(proposal, settings);
    return described && proposalRow(proposal, described, {
      accept: () => acceptProposal(index, redraw, drawn),
      reject: () => updateSession(redraw, drawn, (s) => { s.proposals[index].status = 'rejected'; }),
    });
  });
  const pending = session.proposals.filter((proposal) => proposal.status === 'pending');
  const stale = pending.filter((proposal) => !describeProposal(proposal, settings)).length;
  const accepted = session.proposals.some((proposal) => proposal.status === 'accepted');
  const kept = session.proposals.some((proposal) => proposal.status === 'kept' && isShown(proposal.shown));

  return h('section', { class: 'card ai-review' },
    h('h2', { class: 'card__title' }, 'Разбор недели с ИИ'),
    // A request made on another week can end while this review is on screen (for example
    // "Новый разбор не сохранён…" after a "no"): say how it ended here too.
    aiError(session.weekStart),
    isPlanSessionUnsaved() && h('p', { class: 'hint hint--warning hint--top', role: 'alert' },
      'Не удалось сохранить разбор на устройстве (возможно, мало места). Пока приложение открыто, всё работает, '
      + 'но после перезапуска вернётся прежнее состояние разбора, и принятое сейчас кнопкой «Вернуть как было» уже не вернуть.'),
    h('p', { class: 'ai-review__text' }, session.review),
    session.proposals.length === 0 && h('p', { class: 'muted hint' }, 'Менять план Claude не предложил.'),
    h('ul', { class: 'proposals' }, rows),
    stale > 0 && h('p', { class: 'muted hint' },
      `Не показано предложений: ${stale} — они не подходят к текущему плану (например, блок наехал бы на соседний).`),
    kept && h('p', { class: 'muted hint' },
      'Что помечено «Осталось», вернуть сразу нельзя: с тех пор это уже поменяли в настройках, '
      + 'или старое значение не подходит к текущему плану. Если нужно, поправь это в настройках.'),
    h('div', { class: 'ai-review__actions' },
      accepted && h('button', { class: 'btn', onclick: () => undoAccepted(redraw, drawn) }, 'Вернуть как было'),
      h('button', {
        class: 'btn btn--ghost',
        onclick: () => {
          if (isStillSaved(drawn, loadPlanSession())) {
            savePlanSession(null);
            dropErrorShownOn(session.weekStart); // a running request keeps going, and the button off
          }
          redraw();
        },
      }, 'Закрыть разбор'),
    ),
  );
}

/** What a decided proposal was saved with to show it: { title, from, to }. */
function isShown(shown) {
  return typeof shown === 'object' && shown !== null
    && ['title', 'from', 'to'].every((key) => typeof shown[key] === 'string');
}

/** One proposal: what changes, why, and the two buttons (a badge instead once it is decided). */
function proposalRow(proposal, shown, actions, badge) {
  return h('li', { class: `proposal${actions ? '' : ' is-accepted'}` },
    h('div', { class: 'proposal__head' },
      h('span', { class: 'proposal__title' }, shown.title),
      !actions && h('span', { class: proposal.status === 'kept' ? 'badge' : 'badge badge--success' }, badge),
    ),
    h('p', { class: 'proposal__change' },
      h('span', { class: 'proposal__from' }, shown.from), ' → ', h('strong', {}, shown.to)),
    typeof proposal.reason === 'string' && proposal.reason && h('p', { class: 'proposal__reason' }, proposal.reason),
    actions && h('div', { class: 'proposal__actions' },
      h('button', { class: 'btn btn--primary', onclick: actions.accept }, 'Принять'),
      h('button', { class: 'btn', onclick: actions.reject }, 'Отклонить'),
    ),
  );
}

const CLIPBOARD_TIMEOUT_MS = 2000;

async function copyWeek(stats) {
  const text = weekToText(stats);
  try {
    // The Clipboard API exists only on HTTPS (or localhost). Over http://192.168.x.x
    // on an iPhone it is missing; some browsers also leave the request hanging behind
    // a permission prompt. In both cases the manual-copy box is shown instead.
    await Promise.race([
      navigator.clipboard.writeText(text),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Clipboard timeout')), CLIPBOARD_TIMEOUT_MS)),
    ]);
    return { status: 'copied' };
  } catch {
    return { status: 'manual', text };
  }
}

// ---------- days ----------

/** `days` are the raw day records: own tasks are counted from them (they are not in the stats). */
function daysCard(stats, days, onOpen) {
  return h('section', { class: 'card' },
    h('h2', { class: 'card__title' }, 'По дням'),
    h('ol', { class: 'days' }, stats.days.map((day) => dayRow(day, days[day.date]?.ownTasks?.length ?? 0, onOpen))),
    h('p', { class: 'muted hint' }, 'Нажми на день: прошлый — исправить отметки, будущий — спланировать.'),
  );
}

/**
 * Today opens "Сегодня", an earlier day its own screen to fix marks, a later day its plan.
 * Days before tracking started are not links.
 */
function dayRow(day, ownCount, onOpen) {
  const [label, modifier] = dayStatus(day);
  const planned = [
    day.drivingLesson && `вождение ${day.drivingLesson.start}`,
    ownCount > 0 && `дел: ${ownCount}`,
    day.mode === 'minimum' && 'режим «минимум»',
  ].filter(Boolean);
  const facts = day.isFuture ? planned : day.hasRecord
    ? [
      day.mode !== 'sick' && `↑ ${day.wakeAt ?? '—'}`,
      `↓ ${day.bedAt ?? '—'}`,
      day.applications > 0 && `откликов: ${day.applications}`,
      day.drivingLesson && `вождение ${day.drivingLesson.start}`,
      day.mode === 'minimum' && 'режим «минимум»',
      day.checkin && `сон ${day.checkin.sleep}, энергия ${day.checkin.energy}`,
    ].filter(Boolean)
    : [];

  const opens = !day.isBeforeStart;
  const content = [
    h('div', { class: 'day-row__head' },
      h('span', { class: 'day-row__date' }, formatDayShort(day.date, day.weekday)),
      h('span', { class: `pill pill--${modifier}` }, label),
      opens && h('span', { class: 'day-row__chevron', 'aria-hidden': 'true' }, '›'),
    ),
    facts.length > 0 && h('p', { class: 'day-row__facts' }, facts.join(' · ')),
    day.focus && h('p', { class: 'day-row__facts' }, `Главное: ${day.focus}`),
    day.note && h('p', { class: 'day-row__note' }, day.note),
  ];
  return h('li', { class: `day-row${day.isToday ? ' is-today' : ''}` },
    !opens
      ? content
      : h('a', { class: 'day-row__link', href: day.isToday ? '#today' : `#day/${day.date}`, onclick: onOpen }, content),
  );
}

function dayStatus(day) {
  if (day.isFuture) return ['впереди', 'muted'];
  if (day.mode === 'sick') return ['болел', 'sick'];
  if (day.minimum?.met) return ['засчитан', 'success'];
  if (day.isToday) return ['в процессе', 'accent'];
  if (!day.hasRecord) return ['нет данных', 'muted'];
  return ['не засчитан', 'danger'];
}

// ---------- habits ----------

function habitsCard(stats) {
  const habits = stats.habits.filter((habit) => habit.applicable > 0 || habit.skipped > 0);

  return h('section', { class: 'card' },
    h('h2', { class: 'card__title' }, 'Привычки'),
    habits.length === 0
      ? h('p', { class: 'muted' }, 'За эту неделю пока нет отметок.')
      : [
        // One row per habit: name, a cell per day, the count — the same grid for the header.
        h('div', { class: 'habit habit--header', 'aria-hidden': 'true' },
          h('span'), WEEKDAY_LETTERS.map((letter) => h('span', { class: 'habit__letter' }, letter)), h('span')),
        h('ul', { class: 'habits' }, habits.map((habit) => habitRow(habit, stats))),
        h('p', { class: 'muted hint' }, '✓ сделано · ✗ не сделано · – пропущено осознанно · пунктир — сегодня, ещё не отмечено'),
      ],
  );
}

function habitRow(habit, stats) {
  const streak = stats.streaks?.habits[habit.id];
  return h('li', { class: 'habit' },
    h('span', { class: 'habit__title' }, habit.title,
      streak ? h('small', { class: 'habit__streak' },
        `серия ${streak}${forgivenNote(stats.streaks.forgiven.habits[habit.id], ' (', ')')}`) : null),
    stats.days.map((day) => {
      const value = day.habits[habit.id];
      const [symbol, modifier, text] = day.skipped.includes(habit.id)
        ? ['–', 'skipped', 'пропущено осознанно']
        : cellLook(value, day.isToday);
      return h('span', {
        class: `cell cell--${modifier}`,
        title: `${formatDayShort(day.date, day.weekday)}: ${text}`,
        'aria-label': `${formatDayShort(day.date, day.weekday)}: ${text}`,
      }, symbol);
    }),
    h('span', { class: 'habit__count' }, `${habit.done}/${habit.applicable}`),
  );
}

/** Today is still in progress: an unchecked habit is "pending", not "missed". */
function cellLook(value, isToday) {
  if (value === true) return ['✓', 'done', 'сделано'];
  if (value === false) return isToday ? ['', 'pending', 'ещё не отмечено'] : ['✗', 'missed', 'не сделано'];
  return ['', 'none', 'не нужно'];
}
