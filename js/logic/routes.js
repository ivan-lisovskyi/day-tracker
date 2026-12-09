/**
 * Which screen a URL hash opens. Pure, so it is tested without a browser.
 *
 *   #today, #week, #settings  → that tab
 *   #day/2026-11-21           → an earlier day, to look back and fix its marks
 *   #day/2026-11-30           → a later day, to plan it ("plan")
 * Anything else, and a "day" that is today or not a real date, opens "Сегодня".
 */
import { isRealDateKey } from './time.js';

const TABS = ['today', 'week', 'settings'];

/** @returns {{ name: string, dayKey?: string }} */
export function parseRoute(hash, todayKey) {
  const [name, param] = String(hash ?? '').replace(/^#/, '').split('/');
  if (name === 'day') {
    if (!isRealDateKey(param) || param === todayKey) return { name: 'today' };
    return { name: param < todayKey ? 'day' : 'plan', dayKey: param };
  }
  return { name: TABS.includes(name) ? name : 'today' };
}
