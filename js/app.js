/**
 * App entry point: hash-based router between the three tabs and another day (#day/<date>):
 * an earlier one to fix its marks, a later one to plan it.
 * Each screen exports { title, render(root, dayKey) }; render may return a cleanup
 * function (unsubscribe, clear timers) that runs when another screen opens.
 */
import * as today from './ui/today.js';
import * as week from './ui/week.js';
import * as settings from './ui/settings.js';
import { isAppError, renderErrorScreen } from './ui/errorScreen.js';
import { registerServiceWorker, requestPersistentStorage } from './pwa.js';
import { parseRoute } from './logic/routes.js';
import { dayKeyFor } from './logic/time.js';
import * as store from './state/store.js';

/** An earlier day reuses the "Сегодня" screen and keeps the "Неделя" tab lit: it is opened from there. */
const pastDay = { title: 'Прошлый день', tab: 'week', render: today.renderPastDay };
/** A later day, to plan it: opened from "Неделя", the week strip or "Закрыть день". */
const planDay = { title: 'План на день', tab: 'week', render: today.renderPlanDay };
const routes = { today, week, settings, day: pastDay, plan: planDay };

const screenEl = document.getElementById('screen');
const titleEl = document.getElementById('screen-title');
let cleanupScreen = null;
let shownRoute = null;

function currentRoute() {
  return parseRoute(location.hash, dayKeyFor(new Date(), store.getData().settings.dayBoundary));
}

function render() {
  try {
    shownRoute = currentRoute();
  } catch (err) {
    // The stored data cannot be loaded (for example, it was saved by a newer version): say so, write nothing.
    shownRoute = null;
    cleanupScreen?.();
    cleanupScreen = null;
    renderErrorScreen(screenEl, err);
    return;
  }
  const { name, dayKey } = shownRoute;
  const screen = routes[name];
  const tab = screen.tab ?? name;
  if (!['day', 'plan', 'week'].includes(name)) week.forgetReturnWeek();

  titleEl.textContent = screen.title;
  document.title = `${screen.title} · Мой день`;

  for (const link of document.querySelectorAll('.tabbar__item')) {
    if (link.dataset.route === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  cleanupScreen?.();
  cleanupScreen = null;
  screenEl.replaceChildren();
  try {
    cleanupScreen = screen.render(screenEl, dayKey) ?? null;
  } catch (err) {
    renderErrorScreen(screenEl, err);
  }
  window.scrollTo(0, 0);
}

// An error in a later redraw (after a tap) also lands on the error screen instead of a frozen page.
// Errors from other scripts on the page (Safari's own tools, extensions) are left alone.
window.addEventListener('error', (event) => {
  if (!isAppError(event, window.location.origin)) {
    console.warn('Ignored an error from outside the app:', event.message);
    return;
  }
  shownRoute = null; // as in render(): the error screen stays until the user acts on it
  cleanupScreen?.();
  cleanupScreen = null;
  renderErrorScreen(screenEl, event.error);
});

/**
 * The day turns while the app stays open (often overnight in the background): a planned day
 * becomes today, so its plan screen gives way to "Сегодня". Not while typing: the next check does it.
 */
function followDayChange() {
  if (!shownRoute) return; // the error screen stays until the user acts on it
  const route = currentRoute();
  if (route.name === shownRoute.name && route.dayKey === shownRoute.dayKey) return;
  const active = document.activeElement;
  if (active && screenEl.contains(active) && active.matches('input, textarea, select')) return;
  render();
}

/**
 * Most fields save on "change", which fires when they lose focus. iOS may close the app in the
 * background without that, so typed text is committed as the app is hidden.
 */
function commitTyping() {
  const active = document.activeElement;
  if (active && screenEl.contains(active) && active.matches('input, textarea')) active.blur();
}

window.addEventListener('hashchange', render);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') followDayChange();
  else commitTyping();
});
window.addEventListener('pagehide', commitTyping);
setInterval(followDayChange, 30_000);
render();

registerServiceWorker();
requestPersistentStorage();
