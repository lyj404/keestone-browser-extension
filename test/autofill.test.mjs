import assert from 'node:assert/strict';
import {test} from 'node:test';

import {autoFillIntentKey, globalAutoFillId, globalAutoFillMatch, httpSavePromptsId, httpSavePromptsMatch, httpsOrigin, legacyAutoFillSite, savePromptsId} from '../dist/js/protocol.js';

test('autofill scopes account choices to a permitted document and fetches only the selected login', async (t) => {
  const id = 'fixture-extension';
  const popup = `chrome-extension://${id}/popup.html`;
  const href = 'https://example.test/login';
  const secondHref = 'https://second.test:8443/login';
  const legacy = legacyAutoFillSite(href);
  const sender = {id, tab: {id: 1}, documentId: 'current', frameId: 0, url: href};
  const tab = {id: 1, url: href};
  const scripts = new Map([[legacy.id, {id: legacy.id, matches: [legacy.match]}]]);
  const grants = new Set([legacy.match]);
  const nativeCalls = [];
  const executions = [];
  const local = {};
  const session = new Map();
  let listener;
  let installed;
  let permissionAdded;
  let permissionRemoved;
  let activated;
  let watcherInjections = 0;
  let eligible = true;
  let selectionValid = true;
  let truncated = false;
  const accounts = [{id: 'first', title: 'Fixture', username: 'fixture-user', hasTotp: false}];

  globalThis.chrome = {
    runtime: {
      id,
      getURL: () => popup,
      onInstalled: {addListener: (callback) => installed = callback},
      onMessage: {addListener: (callback) => listener = callback},
      sendNativeMessage: async (_, request) => {
        nativeCalls.push(request);
        if (request.method === 'status') return {status: 'locked'};
        if (request.method === 'listAccounts') {
          const matched = [httpsOrigin(href), httpsOrigin(secondHref)].includes(request.origin);
          return {accounts: matched ? accounts : [], session: 'vault-session', truncated};
        }
        if (request.method === 'getLogin') return {username: 'fixture-user', password: 'fixture password'};
        throw new Error(`Unexpected native request ${request.method}`);
      },
    },
    storage: {
      local: {
        setAccessLevel: async () => {},
        get: async () => ({...local}),
        set: async (values) => Object.assign(local, values),
      },
      session: {
        get: async (key) => key === null ? Object.fromEntries(session) : {[key]: session.get(key)},
        remove: async (key) => session.delete(key),
      },
    },
    tabs: {
      query: async () => [tab],
      sendMessage: async () => {},
      onActivated: {addListener: (callback) => activated = callback},
      onRemoved: {addListener: () => {}},
    },
    alarms: {onAlarm: {addListener: () => {}}},
    windows: {onFocusChanged: {addListener: () => {}}},
    permissions: {
      contains: async ({origins}) => origins.every((origin) => grants.has(origin)),
      getAll: async () => ({origins: [...grants]}),
      remove: async ({origins}) => origins.forEach((origin) => grants.delete(origin)),
      onAdded: {addListener: (callback) => permissionAdded = callback},
      onRemoved: {addListener: (callback) => permissionRemoved = callback},
    },
    scripting: {
      getRegisteredContentScripts: async ({ids} = {}) =>
        [...scripts.values()].filter((script) => !ids || ids.includes(script.id)),
      registerContentScripts: async (entries) => entries.forEach((script) => scripts.set(script.id, script)),
      unregisterContentScripts: async ({ids}) => ids.forEach((scriptId) => scripts.delete(scriptId)),
      executeScript: async (request) => {
        if (request.target.frameIds) return [{documentId: 'current', frameId: 0, result: tab.url}];
        assert.deepEqual(request.target, {tabId: 1, documentIds: ['current']});
        if (request.files) {
          watcherInjections++;
          return [];
        }
        executions.push(request.args);
        const [, , action] = request.args;
        const result = !eligible || (action.selection && !selectionValid)
          ? {error: 'autoFillSkipped'} : {ok: true};
        return [{frameId: 0, result}];
      },
    },
  };
  try {
    await import('../dist/js/background.js');
    const send = (request, from) => new Promise((resolve) => {
      if (!listener(request, from, resolve)) resolve(undefined);
    });
    const attempt = (from = sender) => send({action: 'autoFill', href: from.url}, from);
    const select = (offer, accountId, from = sender) =>
      send({action: 'selectAccount', href: from.url, offerId: offer.id, accountId}, from);
    const fromPopup = (request) => send(request, {id, url: popup});
    const toggle = (enabled) => fromPopup({action: 'setAutoFill', enabled});

    const saveSite = {origin: httpsOrigin(href), blocked: false, needsHttpPermission: false};
    assert.deepEqual(await fromPopup({action: 'load'}), {status: 'locked', autoFillMode: 'sites', savePrompts: false, saveSite});
    nativeCalls.length = 0;
    assert.deepEqual(await attempt({...sender, url: secondHref}), {});
    assert.deepEqual(nativeCalls, []);
    assert.deepEqual(await toggle(true), {error: 'autoFillPermissionDenied'});
    assert.equal(scripts.has(legacy.id), true);
    assert.deepEqual(await attempt(), {waitForFocus: true});
    assert.equal(executions.at(-1)[2].offer.accounts.length, 1);
    assert.deepEqual(nativeCalls.map((request) => request.method), ['listAccounts']);
    nativeCalls.length = 0;
    grants.add(globalAutoFillMatch);
    assert.deepEqual(await toggle(true), {ok: true});
    assert.deepEqual(scripts.get(globalAutoFillId).matches, ['https://*/*']);
    assert.equal(scripts.get(globalAutoFillId).persistAcrossSessions, true);
    assert.equal(scripts.has(legacy.id), false);
    assert.equal(watcherInjections, 1);
    assert.equal(await attempt({...sender, frameId: 1}), undefined);
    assert.equal(await attempt({...sender, tab: {id: 1, incognito: true}}), undefined);
    assert.deepEqual(await attempt({...sender, url: 'https://example.test:8443/login'}), {});
    assert.deepEqual(nativeCalls, []);

    eligible = false;
    assert.deepEqual(await attempt(), {});
    assert.deepEqual(nativeCalls, []);
    eligible = true;
    accounts.push({...accounts[0], id: 'second', username: 'other-user'});
    assert.deepEqual(await attempt(), {waitForFocus: true});
    assert.deepEqual(nativeCalls.map((request) => request.method), ['listAccounts']);
    const {offer} = executions.at(-1)[2];
    assert.deepEqual(offer.accounts, [
      {id: 'first', title: 'Fixture', username: 'fixture-user'},
      {id: 'second', title: 'Fixture', username: 'other-user'},
    ]);
    assert.deepEqual(await select(offer, 'missing'), {filled: false});
    assert.deepEqual(await select(offer, 'second', {...sender, documentId: 'new-document'}), {filled: false});
    assert.deepEqual(await select(offer, 'second', {...sender, url: secondHref}), {filled: false});
    assert.deepEqual(nativeCalls.map((request) => request.method), ['listAccounts']);
    assert.deepEqual(await select(offer, 'second'), {filled: true});
    assert.equal(nativeCalls.at(-1).id, 'second');
    assert.deepEqual(executions.at(-1)[2], {selection: offer.id});
    assert.deepEqual(await select(offer, 'first'), {filled: false});
    assert.equal(nativeCalls.filter((request) => request.method === 'getLogin').length, 1);
    accounts.pop();
    truncated = true;
    assert.deepEqual(await attempt(), {waitForFocus: true});
    assert.equal(executions.at(-1)[2].offer.truncated, true);
    truncated = false;

    assert.deepEqual(await attempt(), {waitForFocus: true});
    const single = executions.at(-1)[2].offer;
    assert.equal(single.accounts.length, 1);
    selectionValid = false;
    assert.deepEqual(await select(single, 'first'), {filled: false});
    assert.equal(nativeCalls.at(-1).method, 'listAccounts');
    selectionValid = true;
    nativeCalls.length = 0;
    assert.deepEqual(await attempt(), {waitForFocus: true});
    const singleOffer = executions.at(-1)[2].offer;
    assert.deepEqual(singleOffer.accounts, [{id: 'first', title: 'Fixture', username: 'fixture-user'}]);
    assert.deepEqual(nativeCalls.map((request) => request.method), ['listAccounts']);
    assert.equal(executions.at(-1)[1], null);
    assert.deepEqual(await select(singleOffer, 'first'), {filled: true});
    assert.deepEqual(nativeCalls.at(-1), {
      version: 1, method: 'getLogin', token: undefined,
      origin: httpsOrigin(href), id: 'first', session: 'vault-session',
    });
    assert.deepEqual(executions.at(-1), [
      href, {username: 'fixture-user', password: 'fixture password'}, {selection: singleOffer.id},
    ]);
    tab.url = secondHref;
    activated();
    await new Promise(setImmediate);
    assert.equal(watcherInjections, 2);
    assert.deepEqual(await attempt({...sender, url: secondHref}), {waitForFocus: true});
    const secondOffer = executions.at(-1)[2].offer;
    assert.equal(nativeCalls.at(-1).method, 'listAccounts');
    assert.deepEqual(await select(secondOffer, 'first', {...sender, url: secondHref}), {filled: true});
    assert.equal(nativeCalls.at(-1).origin, 'https://second.test:8443');

    tab.url = 'https://second.test:443/login';
    assert.deepEqual(await attempt({...sender, url: tab.url}), {waitForFocus: true});
    assert.equal(nativeCalls.at(-1).method, 'listAccounts');
    assert.equal(nativeCalls.at(-1).origin, 'https://second.test:443');
    tab.url = href;
    assert.deepEqual(await attempt(), {waitForFocus: true});
    const revoked = executions.at(-1)[2].offer;
    await toggle(false);
    assert.equal(scripts.size, 0);
    assert.equal(grants.size, 0);
    assert.deepEqual(await attempt(), {});
    assert.deepEqual(await select(revoked, 'first'), {filled: false});
    assert.equal(nativeCalls.at(-1).method, 'listAccounts');

    session.set(autoFillIntentKey, Date.now() + 60_000);
    grants.add(globalAutoFillMatch);
    permissionAdded({origins: [globalAutoFillMatch]});
    await new Promise(setImmediate);
    assert.equal(scripts.has(globalAutoFillId), true);
    assert.equal(session.has(autoFillIntentKey), false);

    await t.test('reload restores both site features independently and respects revocation', async () => {
      const toggleSaving = (enabled) => fromPopup({action: 'setSavePrompts', enabled});
      const load = () => fromPopup({action: 'load'});
      let update = 0;
      async function reload({clearScripts = true} = {}) {
        if (clearScripts) scripts.clear();
        session.clear();
        await import(`../dist/js/background.js?update=${++update}`);
        installed({reason: 'update'});
        return load();
      }

      assert.deepEqual(await toggleSaving(true), {ok: true});
      assert.deepEqual(await reload(), {status: 'locked', autoFillMode: 'global', savePrompts: true, saveSite});
      assert.deepEqual([...scripts.keys()], [globalAutoFillId, savePromptsId]);
      grants.add(httpSavePromptsMatch);
      await reload();
      assert.deepEqual(scripts.get(httpSavePromptsId).matches, [httpSavePromptsMatch]);
      assert.deepEqual(scripts.get(globalAutoFillId).matches, [globalAutoFillMatch]);
      grants.delete(httpSavePromptsMatch);
      permissionRemoved({origins: [httpSavePromptsMatch]});
      assert.equal((await load()).savePrompts, true);
      assert.equal(scripts.has(httpSavePromptsId), false);

      assert.deepEqual(await toggleSaving(false), {ok: true});
      assert.deepEqual(await reload(), {status: 'locked', autoFillMode: 'global', savePrompts: false, saveSite});
      assert.deepEqual([...scripts.keys()], [globalAutoFillId]);

      assert.deepEqual(await toggleSaving(true), {ok: true});
      assert.deepEqual(await toggle(false), {ok: true});
      assert.deepEqual(await reload(), {status: 'locked', autoFillMode: 'off', savePrompts: true, saveSite});
      assert.deepEqual([...scripts.keys()], [savePromptsId]);

      for (const key of Object.keys(local)) delete local[key];
      await reload({clearScripts: false});
      assert.deepEqual(await reload(), {status: 'locked', autoFillMode: 'off', savePrompts: true, saveSite});

      grants.delete(globalAutoFillMatch);
      permissionRemoved({origins: [globalAutoFillMatch]});
      assert.deepEqual(await load(), {status: 'locked', autoFillMode: 'off', savePrompts: false, saveSite});
      grants.add(globalAutoFillMatch);
      assert.deepEqual(await reload(), {status: 'locked', autoFillMode: 'off', savePrompts: false, saveSite});

      for (const key of Object.keys(local)) delete local[key];
      assert.deepEqual(await reload(), {status: 'locked', autoFillMode: 'off', savePrompts: false, saveSite});
      assert.equal(scripts.size, 0);
    });
  } finally {
    delete globalThis.chrome;
  }
});
