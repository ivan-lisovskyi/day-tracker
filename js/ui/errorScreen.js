/**
 * Shown instead of a screen when rendering throws. It must never leave the user stuck:
 * the data can still be saved to a file, a backup can be restored, and the app reloaded.
 * When the data was saved by a newer version, this version must not touch it: saving still
 * works (the data as stored), restoring is not offered, and the update can be fetched from here.
 */
import { h } from './dom.js';
import { restoreBackup, saveBackup, saveStoredData } from './backup.js';
import { checkForUpdate } from '../pwa.js';

const UPDATE_RESULTS = {
  found: 'Новая версия загружается. Когда внизу появится «Перезапустить», нажми его.',
  latest: 'Более новой версии на сервере не нашлось. Сохрани данные в файл, чтобы они точно не потерялись.',
  offline: 'Не получилось проверить: нет связи. Попробуй позже.',
  unsupported: 'Здесь нельзя проверить обновление. Закрой приложение полностью и открой снова.',
};

/**
 * Whether a window "error" event came from the app's own code. Scripts from elsewhere (Safari's
 * page tools, an extension) also report there: the browser hides their details (no error object,
 * "Script error.") or names their own file. Those must not replace a working screen.
 */
export function isAppError(event, origin) {
  if (!event.error) return false;
  return !event.filename || event.filename.startsWith(`${origin}/`);
}

export function renderErrorScreen(root, error) {
  console.error(error);
  const newerData = error?.code === 'newer-version';

  const status = h('p', { class: 'hint', role: 'status' });
  const setStatus = (text) => { status.textContent = text; };

  const fileInput = h('input', {
    type: 'file', accept: 'application/json,.json', class: 'visually-hidden', tabindex: -1,
    onchange: async (e) => {
      const [file] = e.target.files;
      e.target.value = '';
      if (!file) return;
      const result = await restoreBackup(file);
      setStatus(result.text);
      if (result.ok) window.location.reload();
    },
  });

  const save = async () => {
    try {
      if (await (newerData ? saveStoredData() : saveBackup())) setStatus('Данные сохранены в файл.');
    } catch (err) {
      setStatus(`Не удалось сохранить: ${err.message}`);
    }
  };

  root.replaceChildren(
    h('section', { class: 'card error-screen' },
      h('h2', { class: 'card__title' }, newerData ? 'Нужна новая версия' : 'Что-то пошло не так'),
      newerData
        ? h('p', {}, 'Данные записаны более новой версией приложения. Эта версия их не трогает, чтобы ничего не потерять. Обнови приложение — данные откроются в новой версии.')
        : h('p', {}, 'Экран не удалось показать. Твои данные на месте — их можно сохранить в файл или восстановить из бэкапа.'),
      !newerData && h('p', { class: 'muted hint' }, `Ошибка: ${error?.message ?? error}`),
      newerData && h('button', {
        class: 'btn btn--primary btn--block',
        onclick: async () => {
          let result;
          try {
            result = await checkForUpdate();
          } catch {
            result = 'offline'; // the check itself failed: say so rather than show nothing
          }
          setStatus(UPDATE_RESULTS[result]);
        },
      }, 'Проверить обновление'),
      h('button', { class: `btn btn--block${newerData ? '' : ' btn--primary'}`, onclick: save }, 'Сохранить данные в файл'),
      // Restoring over data from a newer version would replace it for good.
      !newerData && h('button', { class: 'btn btn--block', onclick: () => fileInput.click() }, 'Восстановить из бэкапа…'),
      h('button', { class: 'btn btn--block btn--ghost', onclick: () => window.location.reload() }, 'Перезагрузить'),
      status,
      !newerData && fileInput,
    ),
  );
}
