import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

import {fillLogin} from '../dist/js/page.js';

test('a prefilled form offers KeeStone accounts and changes fields only on selection', () => {
  const href = 'https://example.test/login';
  const form = Object.assign(new EventTarget(), {
    method: 'post',
    noValidate: false,
    attributes: new Map(),
    getAttribute(name) { return this.attributes.get(name) ?? null; },
    hasAttribute(name) { return this.attributes.has(name); },
    matches(selector) { return this.angular && selector === '.ng-pristine, .ng-dirty'; },
  });
  class Input extends EventTarget {
    #value;
    constructor(type, autocomplete, value) {
      super();
      this.type = type;
      this.autocomplete = autocomplete;
      this.form = form;
      this.name = '';
      this.#value = value;
    }
    get value() { return this.#value; }
    set value(value) { this.#value = value; }
    getClientRects() { return [{}]; }
    hasAttribute(name) { return this.angular && name === 'formcontrolname'; }
    matches() { return false; }
    closest() { return null; }
  }
  const username = new Input('text', 'username', 'browser-user');
  const password = new Input('password', 'current-password', 'a'.repeat(20));
  const fields = [username, password];
  const offer = {id: 'offer', accounts: [{id: 'account', title: 'Fixture', username: 'keestone-user'}]};
  let received;
  const globals = {
    window: null,
    location: new URL(href),
    document: {
      baseURI: href,
      documentElement: {contains: (input) => fields.includes(input)},
      querySelectorAll: () => fields,
      visibilityState: 'visible',
    },
    HTMLInputElement: Input,
    HTMLButtonElement: class {},
    getComputedStyle: () => ({visibility: 'visible'}),
    keestoneAccountPicker: {
      offer: (url, inputs, options) => received = {url, inputs, options},
      matches: (url, inputs, id) => url === received.url && id === received.options.id &&
        inputs.username === received.inputs.username && inputs.password === received.inputs.password,
    },
  };
  globals.window = {top: null};
  globals.window.top = globals.window;
  Object.assign(globalThis, globals);
  try {
    assert.deepEqual(fillLogin(href, null, 'probe'), {ok: true});
    assert.deepEqual(fillLogin(href, null, {offer}), {ok: true});
    assert.equal(received.options, offer);
    assert.equal(username.value, 'browser-user');
    assert.equal(password.value, 'a'.repeat(20));

    const login = {username: 'keestone-user', password: 'b'.repeat(20)};
    assert.deepEqual(fillLogin(href, login, {selection: 'expired'}), {error: 'pageChanged'});
    assert.equal(password.value, 'a'.repeat(20));
    assert.deepEqual(fillLogin(href, login, {selection: offer.id}), {ok: true});
    assert.equal(username.value, login.username);
    assert.equal(password.value, login.password);

    form.method = 'get';
    assert.deepEqual(fillLogin(href, null, 'probe'), {error: 'unsafeForm'});
    form.angular = form.noValidate = username.angular = password.angular = true;
    assert.deepEqual(fillLogin(href, null, 'probe'), {ok: true});
    assert.deepEqual(fillLogin(href, null, {offer}), {ok: true});
    assert.deepEqual(fillLogin(href, login, {selection: offer.id}), {ok: true});
    let receivedSubmit = false;
    form.addEventListener('submit', () => { receivedSubmit = true; });
    assert.equal(form.dispatchEvent(new Event('submit', {cancelable: true})), false);
    assert.equal(receivedSubmit, true);

    password.name = 'password';
    assert.deepEqual(fillLogin(href, null, 'probe'), {error: 'unsafeForm'});
    password.name = '';
    form.attributes.set('method', 'get');
    assert.deepEqual(fillLogin(href, null, 'probe'), {error: 'unsafeForm'});
  } finally {
    for (const key of Object.keys(globals)) delete globalThis[key];
    delete globalThis.keestoneGuardedForms;
  }
});

test('the page watcher requests and retains suggestions for a prefilled password field', () => {
  const href = 'https://example.test/login';
  const password = {value: 'a'.repeat(20), isConnected: true, getClientRects: () => [{}]};
  const fields = {password};
  const offer = {id: 'offer', expiresAt: Date.now() + 45_000};
  const timers = [];
  const messages = [];
  const context = {
    location: {href},
    document: {
      visibilityState: 'visible',
      activeElement: null,
      querySelectorAll: () => [password],
      addEventListener() {},
    },
    window: {addEventListener() {}},
    MutationObserver: class { observe() {} },
    setTimeout: (callback) => timers.push(callback),
    clearTimeout() {},
    chrome: {runtime: {sendMessage: async (message) => messages.push({...message})}},
  };
  runInNewContext(readFileSync(new URL('../dist/js/autofill.js', import.meta.url), 'utf8'), context);
  timers.shift()();
  assert.deepEqual(messages, [{action: 'autoFill', href}]);

  context.document.visibilityState = 'hidden';
  context.keestoneAccountPicker.offer(href, fields, offer);
  password.value = 'b'.repeat(20);
  assert.equal(context.keestoneAccountPicker.matches(href, fields, offer.id), true);
});
