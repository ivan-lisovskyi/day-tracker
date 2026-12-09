/**
 * Just enough of a browser to draw a screen in node and press its buttons: localStorage in memory
 * (a key can be made to refuse writes, like a full storage), a page that keeps elements as plain
 * objects, confirm() with a chosen answer, and a fetch that never leaves the machine (each call
 * waits until the test settles it).
 */
export const memory = new Map();
let refuse = () => false;
export const refuseWrites = (fn) => { refuse = fn; };

const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

define('localStorage', {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => {
    if (refuse(key)) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
    memory.set(key, String(value));
  },
  removeItem: (key) => memory.delete(key),
  key: (i) => [...memory.keys()][i] ?? null,
  get length() { return memory.size; },
});

export const fetches = [];
define('fetch', (url, options) => new Promise((resolve, reject) => fetches.push({ url, options, resolve, reject })));
export const reply = (body) => new Response(JSON.stringify(body), { status: 200 });

class FakeNode {}
class Text extends FakeNode {
  constructor(text) { super(); this.text = text; }
  get textContent() { return this.text; }
}
class Element extends FakeNode {
  constructor(tag) { super(); this.tag = tag; this.attrs = {}; this.children = []; this.listeners = {}; }
  setAttribute(key, value) { this.attrs[key] = value; }
  removeAttribute(key) { delete this.attrs[key]; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  contains() { return false; }
  matches() { return false; }
  querySelectorAll() { return []; }
  get textContent() { return this.children.map((child) => child.textContent).join(''); }
  set textContent(text) { this.children = [new Text(String(text))]; }
}
define('Node', FakeNode);
const documentListeners = {};
define('document', {
  createElement: (tag) => new Element(tag),
  createTextNode: (text) => new Text(text),
  visibilityState: 'visible',
  activeElement: null,
  addEventListener: (type, fn) => { (documentListeners[type] ??= []).push(fn); },
  removeEventListener: (type, fn) => {
    documentListeners[type] = (documentListeners[type] ?? []).filter((f) => f !== fn);
  },
});
define('window', globalThis);
define('scrollTo', () => {});
const windowListeners = {};
define('addEventListener', (type, fn) => { (windowListeners[type] ??= []).push(fn); });
define('removeEventListener', (type, fn) => {
  windowListeners[type] = (windowListeners[type] ?? []).filter((f) => f !== fn);
});

/** Runs `fn` as the browser runs an event handler or a timer: an exception goes to window "error". */
export function asBrowser(fn, filename = `${globalThis.location?.origin ?? ''}/js/app.js`) {
  try {
    fn();
  } catch (error) {
    for (const listener of windowListeners.error ?? []) listener({ error, filename, message: error.message });
  }
}

/** What another tab of the app does: saves `change` of the stored data, and the browser tells this tab. */
export function otherTabSaves(change) {
  const data = JSON.parse(memory.get('day-tracker'));
  change(data);
  const text = JSON.stringify(data);
  memory.set('day-tracker', text);
  for (const fn of windowListeners.storage ?? []) fn({ key: 'day-tracker', newValue: text });
}

export const confirms = [];
let answer = () => true;
export const answerConfirm = (fn) => { answer = fn; };
define('confirm', (text) => { confirms.push(text); return answer(text); });

/** Back to a clean page: nothing asked, nothing sent, every write accepted. */
export function reset() {
  confirms.length = 0;
  fetches.length = 0;
  refuse = () => false;
  answer = () => true;
}

export const screen = () => document.createElement('main');

/** The first element under `root` that `pred` accepts. */
export function find(root, pred) {
  return all(root, pred)[0] ?? null;
}

function all(node, pred, out = []) {
  if (node instanceof Element) {
    if (pred(node)) out.push(node);
    node.children.forEach((child) => all(child, pred, out));
  }
  return out;
}

const buttons = (root) => all(root, (node) => node.tag === 'button');
export const hasButton = (root, label) => buttons(root).some((node) => node.textContent.includes(label));

/** Presses the nth button whose text includes `label`; returns what its handler returned. */
export function press(root, label, nth = 0) {
  const button = buttons(root).filter((node) => node.textContent.includes(label))[nth];
  if (!button) throw new Error(`no button "${label}": ${buttons(root).map((node) => node.textContent).join(' | ')}`);
  if ('disabled' in button.attrs) throw new Error(`button "${label}" is disabled`);
  return button.listeners.click.map((fn) => fn())[0];
}

/** Text of the AI card (the review or the button), and of its alert line. */
export const aiCard = (root) => all(root, (node) => node.tag === 'section' && node.textContent.includes('Разбор недели с ИИ'))
  .map((node) => node.textContent).join('\n');
export const alertText = (root) => all(root, (node) => node.attrs.role === 'alert').map((node) => node.textContent).join('\n');
export const weekLabel = (root) => all(root, (node) => node.attrs.class === 'week-nav__label')[0]?.textContent ?? '';
export const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
