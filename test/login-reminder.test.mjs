import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

async function verifyLoginReminder(protocol) {
  const location = {protocol, pathname: '/signin'};
  const messages = [];
  const handlers = new Map();
  const timers = new Map();
  let tick = 0;
  let pending;
  let passwordVisible = true;
  let signedIn = false;
  let pageChanged;
  let observerOptions;
  class Input {
    constructor(type, autocomplete, value) {
      Object.assign(this, {type, autocomplete, value, name: '', id: '', placeholder: ''});
    }
    getClientRects() { return [{}]; }
    closest() { return null; }
    compareDocumentPosition() { return 4; }
  }
  class Form {
    elements = [new Input('email', 'username', 'fixture-user'), new Input('password', 'current-password', 'a'.repeat(12))];
  }
  const form = new Form();
  const logout = {textContent: 'Sign out', getClientRects: () => [{}], closest: () => null, getAttribute: () => null};
  const window = {addEventListener: (name, handler) => handlers.set(name, handler)};
  window.top = window;
  const context = {
    window, location,
    HTMLFormElement: Form,
    HTMLInputElement: Input,
    HTMLAnchorElement: class {},
    Node: {DOCUMENT_POSITION_FOLLOWING: 4},
    getComputedStyle: () => ({visibility: 'visible'}),
    document: {
      querySelector: () => null,
      querySelectorAll: (selector) => selector.startsWith('input[type=password]')
        ? (passwordVisible ? [form.elements[1]] : []) : (signedIn ? [logout] : []),
    },
    MutationObserver: class {
      constructor(callback) { pageChanged = callback; }
      observe(_, options) { observerOptions = options; }
      disconnect() {}
    },
    setTimeout: (fn, delay) => { timers.set(++tick, {fn, delay}); return tick; },
    clearTimeout: (key) => timers.delete(key),
    chrome: {
      runtime: {
        onMessage: {addListener() {}},
        sendMessage: async (message) => {
          messages.push({...message});
          if (message.action === 'pageLoginSubmitted') pending = {id: 'fixture', expiresAt: Date.now() + 30_000};
          if (message.action === 'pendingPageLogin') return pending;
        },
      },
    },
  };
  runInNewContext(readFileSync(new URL('../dist/js/save-prompts.js', import.meta.url), 'utf8'), context);
  await new Promise(setImmediate);
  handlers.get('submit')({isTrusted: false, target: form});
  assert.equal(messages.some(({action}) => action === 'pageLoginSubmitted'), false);
  handlers.get('submit')({isTrusted: true, target: form});
  await new Promise(setImmediate);
  assert.deepEqual(messages.find(({action}) => action === 'pageLoginSubmitted'), {
    action: 'pageLoginSubmitted', username: 'fixture-user', password: 'a'.repeat(12),
  });
  const confirmTimer = () => [...timers.values()].find(({delay}) => delay === 400);
  assert.equal(confirmTimer(), undefined);
  assert.ok(observerOptions.attributeFilter.includes('data-authenticated'));
  assert.equal(observerOptions.characterData, true);
  passwordVisible = false;
  location.pathname = '/error';
  pageChanged();
  assert.equal(confirmTimer(), undefined);
  signedIn = true;
  location.pathname = '/signin/mfa';
  pageChanged();
  assert.equal(confirmTimer(), undefined);
  location.pathname = '/account';
  pageChanged();
  const scheduled = confirmTimer();
  assert.ok(scheduled);
  pageChanged();
  assert.equal(confirmTimer(), scheduled);
  await scheduled.fn();
  assert.deepEqual(messages.at(-1), {action: 'confirmedPageLogin', id: 'fixture'});
}

test('HTTPS login waits for signed-in UI before prompting', () => verifyLoginReminder('https:'));
test('HTTP login waits for signed-in UI before prompting', () => verifyLoginReminder('http:'));
