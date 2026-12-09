/**
 * Browser side of backups: save the file (share sheet on iPhone, download elsewhere)
 * and read a file chosen by the user.
 */
import * as store from '../state/store.js';
import { backupFileName, describeBackup, parseBackup, serializeBackup } from '../logic/backup.js';
import { dayKeyFor, localDateKey, toStamp } from '../logic/time.js';

/**
 * Saves a backup. On iPhone the share sheet offers "Save to Files"; elsewhere the file
 * is downloaded. Returns false if the user cancelled the share sheet.
 */
export async function saveBackup() {
  const now = new Date();
  const stamp = toStamp(now);
  const data = store.getData();
  const name = backupFileName(dayKeyFor(now, data.settings.dayBoundary));
  const file = new File([serializeBackup(data, stamp)], name, { type: 'application/json' });
  if (!await saveFile(file)) return false;

  store.update((draft) => { draft.settings.lastBackupAt = stamp; });
  return true;
}

/**
 * Saves the stored data exactly as it is, for when this version cannot read it (saved by a newer
 * version). A newer version restores it like any backup. False if there is nothing or it was cancelled.
 */
export async function saveStoredData() {
  const text = store.getStoredText();
  if (!text) return false;
  const file = new File([text], backupFileName(localDateKey(new Date())), { type: 'application/json' });
  return saveFile(file);
}

/** Saves stored data that could not be read (store.listUnreadableCopies) as a file. */
export function saveUnreadableCopy(copy) {
  const day = localDateKey(new Date(copy.savedAt));
  const file = new File([copy.text], `day-tracker-unreadable-${day}.json`, { type: 'application/json' });
  return saveFile(file);
}

/**
 * Share sheet on iPhone ("Save to Files"), a download elsewhere. False if the share sheet was closed.
 * Only the file is shared: iOS saves a title or text as a separate text.txt next to it.
 */
async function saveFile(file) {
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if (err.name === 'AbortError') return false; // closed the share sheet
      download(file);
    }
  } else {
    download(file);
  }
  return true;
}

function download(file) {
  const url = URL.createObjectURL(file);
  const link = Object.assign(document.createElement('a'), { href: url, download: file.name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Reads a backup file, asks for confirmation and replaces all data.
 * Returns a message for the UI: { ok: boolean, text: string }.
 */
export async function restoreBackup(file) {
  let data;
  try {
    data = parseBackup(await file.text());
  } catch (err) {
    return { ok: false, text: err.message };
  }

  const { dayCount, firstDay, lastDay } = describeBackup(data);
  const period = dayCount ? ` (с ${firstDay} по ${lastDay})` : '';
  const confirmed = window.confirm(
    `В бэкапе дней: ${dayCount}${period}.\n\nЗаменить ВСЕ текущие данные и настройки данными из файла? Отменить это нельзя.`,
  );
  if (!confirmed) return { ok: false, text: 'Восстановление отменено.' };

  if (!store.replaceAll(data)) {
    const reason = store.getSaveError()?.message;
    return { ok: false, text: `Не удалось сохранить бэкап в телефоне${reason ? `: ${reason}` : ''}. Текущие данные не изменились.` };
  }
  return { ok: true, text: `Восстановлено: дней ${dayCount}.` };
}
