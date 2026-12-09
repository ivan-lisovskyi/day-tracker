import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAppError } from '../js/ui/errorScreen.js';

const origin = 'https://ivan-lisovskyi.github.io';

test('an error thrown by the app itself takes over the screen', () => {
  const error = new TypeError('x is undefined');
  assert.equal(isAppError({ error, message: error.message, filename: `${origin}/day-tracker/js/ui/today.js` }, origin), true);
});

test('a script from elsewhere (Safari tools, an extension) does not replace the screen', () => {
  // Browsers hide the details of errors from other origins: no error object, message "Script error."
  assert.equal(isAppError({ error: null, message: 'Script error.', filename: '' }, origin), false);
  const error = new Error('boom');
  assert.equal(isAppError({ error, message: 'boom', filename: 'safari-web-extension://abc/content.js' }, origin), false);
  assert.equal(isAppError({ error, message: 'boom', filename: 'https://other.example/x.js' }, origin), false);
});

test('an error without a file name but with an error object still counts as the app', () => {
  const error = new Error('thrown from an inline handler');
  assert.equal(isAppError({ error, message: error.message, filename: '' }, origin), true);
});
