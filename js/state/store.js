/**
 * The single source of truth: data lives in memory and is mirrored to localStorage.
 * Screens read with getData(), change with update()/updateDay() and re-render via subscribe().
 *
 * Storage access is isolated here, so switching to IndexedDB later touches only this file.
 */
import { clone, createDay, createInitialData, migrate } from './schema.js';
import { dayKeyFor } from '../logic/time.js';

const STORAGE_KEY = 'day-tracker';
const UNREADABLE_PREFIX = `${STORAGE_KEY}:unreadable:`;

let data = null;
let saveError = null;
/** Unreadable data that could not be kept aside in storage: held here, and nothing is saved over it. */
let unsavedCopy = null;
/**
 * Storage refused to be read on launch, or holds data saved by a newer version: nothing is saved
 * over it.
 */
let readRefused = false;
const listeners = new Set();

function readStorage() {
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch (err) {
    saveError = err;
    readRefused = true;
    return createInitialData();
  }
  if (!raw) return createInitialData();

  try {
    return migrate(JSON.parse(raw));
  } catch (err) {
    if (err instanceof ReferenceError) throw err; // a missing browser feature, not bad data: keep it where it is
    if (err.code === 'newer-version') {
      readRefused = true; // saved by a newer app: never replace it, not even by a restore
      throw err;
    }
    // Never silently lose data: keep the unreadable copy aside (offered back as a file), then start fresh.
    console.error('Stored data could not be read; a copy was kept aside.', err);
    const fresh = createInitialData();
    try {
      localStorage.setItem(`${UNREADABLE_PREFIX}${Date.now()}`, raw);
    } catch (copyErr) {
      unsavedCopy = raw; // no room for a copy: keep the original in place until it is saved to a file
      saveError = copyErr;
      return fresh;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh)); // the copy is safe; don't copy it again next launch
    } catch (err2) {
      saveError = err2;
    }
    return fresh;
  }
}

function writeStorage() {
  if (unsavedCopy !== null || readRefused) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    saveError = null;
  } catch (err) {
    saveError = err;
    console.error('Could not save data.', err);
  }
}

export function getData() {
  if (!data) data = readStorage();
  return data;
}

/** Last storage error, if saving is currently failing (shown as a banner). */
export function getSaveError() {
  return saveError;
}

/**
 * Stored data that could not be read on some launch, newest first: [{ text, savedAt, key }].
 * `key` is null for a copy held only in memory (there was no room to keep it in storage).
 */
export function listUnreadableCopies() {
  const copies = unsavedCopy === null ? [] : [{ text: unsavedCopy, savedAt: Date.now(), key: null }];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(UNREADABLE_PREFIX)) {
        copies.push({ text: localStorage.getItem(key), savedAt: Number(key.slice(UNREADABLE_PREFIX.length)), key });
      }
    }
  } catch {
    /* storage blocked: only the copy held in memory */
  }
  return copies.sort((a, b) => b.savedAt - a.savedAt);
}

/** Forgets one copy (after the user saved it to a file). Dropping the in-memory one lets saving resume. */
export function removeUnreadableCopy(copy) {
  if (copy.key === null) {
    const held = unsavedCopy;
    unsavedCopy = null;
    if (!data) return;
    // Another tab may have saved over the unreadable data meanwhile (this tab did not take that in
    // while it held the copy): then read what is stored now instead of writing a fresh start over it.
    // Removed already (a second tap), or nothing to read: keep this tab's data and save it.
    const stored = getStoredText();
    if (held !== null && stored && stored !== held) reloadFromStorage();
    else writeStorage();
    return;
  }
  try {
    localStorage.removeItem(copy.key);
  } catch {
    /* storage blocked */
  }
}

/** The stored data exactly as saved (for saving it to a file when this version cannot read it). */
export function getStoredText() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Another tab of the app saved: this tab reads the data again, as on launch, so its next save does
 * not write its older copy over that change. Data from a newer version is then left alone (getData
 * throws, and the app shows the "update the app" screen), unreadable data is kept aside as on launch.
 */
function onOtherTabSaved(event) {
  if (event.key !== STORAGE_KEY) return;
  if (data === null || unsavedCopy !== null || readRefused) return; // nothing loaded yet, or nothing is saved here
  reloadFromStorage();
}

/**
 * Reads the stored data again, as on launch, and redraws. Throws for data from a newer version.
 * Nothing stored (removed or emptied elsewhere, never by the app, or storage cannot be read now):
 * this tab's data is then the only copy left, so it stays, and its next save writes it back.
 */
function reloadFromStorage() {
  if (!getStoredText()) return;
  data = null;
  const next = getData(); // read even with no screen subscribed: a restore must then know what is stored
  for (const listener of listeners) listener(next);
}
if (typeof addEventListener === 'function') addEventListener('storage', onOtherTabSaved);

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Applies `mutator` to a copy of the data, saves it and notifies subscribers.
 * Pass { notify: false } for changes that must not re-render (typing in a note).
 */
export function update(mutator, { notify = true } = {}) {
  const draft = clone(getData());
  mutator(draft);
  data = draft;
  writeStorage();
  if (notify) for (const listener of listeners) listener(data);
}

/**
 * Like update(), but for one day; creates the day record if it does not exist yet.
 * A record made for a later day is marked `planOnly`: until something is changed on the day
 * itself it counts as a day the app was not opened (no workout carry-over, "нет данных").
 */
export function updateDay(dayKey, mutator, options) {
  update((draft) => {
    const todayKey = dayKeyFor(new Date(), draft.settings.dayBoundary);
    // The first mark ever starts tracking today (not on an edited earlier day): days before it are not misses.
    draft.settings.trackingSince ??= todayKey;
    const ahead = dayKey > todayKey;
    const day = (draft.days[dayKey] ??= ahead ? { ...createDay(), planOnly: true } : createDay());
    if (!ahead) delete day.planOnly;
    day.done ??= {}; // a day from an old or hand-edited backup may lack these
    day.minimum ??= {};
    mutator(day);
  }, options);
}

/**
 * Replaces everything (used when restoring a backup). `next` must already be migrated.
 * Returns false, keeping the current data, if it could not be saved.
 */
export function replaceAll(next) {
  const previous = data;
  data = clone(next);
  writeStorage();
  if (saveError || unsavedCopy !== null || readRefused) {
    data = previous;
    return false;
  }
  for (const listener of listeners) listener(data);
  return true;
}
