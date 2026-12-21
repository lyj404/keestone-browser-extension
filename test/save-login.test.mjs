import assert from 'node:assert/strict';
import {test} from 'node:test';
import {httpSavePromptsMatch, webOrigin} from '../dist/js/protocol.js';

test('generated and page login drafts save only from their tab and vault after confirmation', async () => {
  const id = 'fixture-extension';
  const popup = `chrome-extension://${id}/popup.html`;
  const origin = 'https://example.test:443';
  const tab = {id: 1, url: 'https://example.test/register'};
  const password = 'a'.repeat(20);
  const pageLogin = {username: 'prefilled-user', password: 'b'.repeat(6)};
  const groups = [{id: 'root', label: 'Vault'}, {id: 'subgroup', label: 'Vault / Websites'}];
  const storage = new Map();
  const preferences = new Map();
  const alarms = new Map();
  const nativeCalls = [];
  let savedLogin;
  let grantHttp = false;
  let documentId = 'register';
  let session = 'first-session';
  let vaultId = 'first-vault';
  let listen;
  let expire;
  let closeTab;
  let watcher;
  const scripts = new Map();
  const event = {addListener() {}};
  globalThis.chrome = {
    runtime: {
      id,
      getURL: () => popup,
      onInstalled: event,
      onMessage: {addListener: (callback) => listen = callback},
      sendNativeMessage: async (_, request) => {
        nativeCalls.push(request);
        switch (request.method) {
          case 'status': return {status: 'ready'};
          case 'listAccounts': return {accounts: [], session, vaultId};
          case 'checkSavedLogin':
            assert.equal(request.origin, webOrigin(tab.url));
            if (request.vaultId !== vaultId) return {error: 'draftVaultChanged'};
            return {saved: request.origin === savedLogin?.origin &&
              request.username === savedLogin.username && request.password === savedLogin.password};
          case 'listSaveGroups':
            assert.equal(request.session, session);
            return request.offset === 0
              ? {vaultId, groups: [groups[0]], nextOffset: 1}
              : {vaultId, groups: [groups[1]]};
          case 'generatePassword': return {password};
          case 'saveLogin':
            savedLogin = {origin: request.origin, username: request.username, password: request.password};
            return {ok: true};
          default: assert.fail(request.method);
        }
      },
    },
    storage: {
      local: {
        setAccessLevel: async () => {},
        get: async () => Object.fromEntries(preferences),
        set: async (values) => Object.entries(values).forEach(([key, value]) => preferences.set(key, value)),
        remove: async (key) => preferences.delete(key),
      },
      session: {
        get: async (key) => key === null ? Object.fromEntries(storage) : {[key]: storage.get(key)},
        set: async (values) => Object.entries(values).forEach(([key, value]) => storage.set(key, value)),
        remove: async (key) => storage.delete(key),
      },
    },
    scripting: {
      getRegisteredContentScripts: async ({ids} = {}) =>
        [...scripts.values()].filter((script) => !ids || ids.includes(script.id)),
      registerContentScripts: async (entries) => entries.forEach((entry) => scripts.set(entry.id, entry)),
      unregisterContentScripts: async ({ids}) => ids.forEach((scriptId) => scripts.delete(scriptId)),
      executeScript: async (request) => {
        if (request.target.frameIds) return [{documentId, frameId: 0, result: tab.url}];
        if (request.files) return [];
        watcher = request;
        return [];
      },
    },
    tabs: {
      query: async () => [tab], onActivated: event, sendMessage: async () => {},
      onRemoved: {addListener: (callback) => closeTab = callback},
    },
    alarms: {
      create: async (name, options) => alarms.set(name, options),
      clear: async (name) => alarms.delete(name),
      onAlarm: {addListener: (callback) => expire = callback},
    },
    windows: {onFocusChanged: event},
    permissions: {
      contains: async ({origins}) => grantHttp || !origins.includes(httpSavePromptsMatch),
      remove: async () => true, onAdded: event, onRemoved: event,
    },
  };

  try {
    await import('../dist/js/background.js');
    const send = (request, sender = {id, url: popup}) => new Promise((resolve) => {
      if (!listen(request, sender, resolve)) resolve(undefined);
    });
    const load = () => send({action: 'load'});
    const generate = ({target, session}) => send({
      action: 'generateForSite', target, session,
      options: {length: 20, lowercase: true, uppercase: false, digits: false, symbols: false},
    });
    const before = await load();
    assert.deepEqual(await generate(before), {password});
    assert.deepEqual(watcher.target, {tabId: tab.id, documentIds: [documentId]});
    const [href, draftId] = watcher.args;
    const capture = {action: 'captureGeneratedLogin', id: draftId, username: 'new-user'};
    const sender = {id, tab: {id: tab.id}, url: href, documentId, frameId: 0};
    await send(capture, {...sender, documentId: 'foreign'});
    await send(capture, {...sender, frameId: 1});
    await send(capture, {...sender, url: 'https://unrelated.test/'});
    assert.equal((await load()).draft.username, '');
    await send(capture, sender);
    assert.equal(nativeCalls.some((request) => request.method === 'saveLogin'), false);

    tab.url = 'https://unrelated.test/';
    documentId = 'unrelated';
    assert.equal((await load()).draft, undefined);
    tab.url = 'https://example.test/account';
    documentId = 'account';
    session = 'after-unlock';
    vaultId = 'other-vault';
    assert.equal((await load()).draft.error, 'draftVaultChanged');
    vaultId = 'first-vault';
    const after = await load();
    assert.deepEqual(after.draft, {id: draftId, username: 'new-user', groups});
    const save = {
      action: 'saveLogin', target: after.target, session, draftId,
      groupId: 'subgroup', title: 'Work portal', username: 'confirmed-user',
    };
    assert.equal(await send(save, sender), undefined);
    assert.deepEqual(await send(save), {ok: true});
    assert.deepEqual(nativeCalls.at(-1), {
      version: 1, method: 'saveLogin', token: undefined,
      origin, session, vaultId, groupId: 'subgroup', title: 'Work portal', username: 'confirmed-user', password,
    });
    assert.equal(storage.size, 0);
    assert.equal(alarms.size, 0);
    assert.deepEqual(await send(save), {error: 'draftUnavailable'});

    await generate(after);
    const [key, draft] = [...storage][0];
    draft.expiresAt = Date.now() - 1;
    expire({name: key});
    await new Promise(setImmediate);
    assert.equal(storage.size, 0);
    await generate(after);
    closeTab(tab.id);
    await new Promise(setImmediate);
    assert.equal(storage.size, 0);

    tab.url = 'https://example.test/sign-in';
    documentId = 'login';
    const submit = {action: 'pageLoginSubmitted', ...pageLogin};
    const pageSender = () => ({id, tab: {id: tab.id}, url: tab.url, documentId, frameId: 0});
    await send(submit, pageSender());
    assert.equal(storage.size, 0);
    assert.deepEqual(await send({action: 'setSavePrompts', enabled: true}), {ok: true});
    assert.equal((await load()).savePrompts, true);
    assert.equal(await send(submit, {...pageSender(), frameId: 1}), undefined);
    assert.equal(storage.size, 0);
    nativeCalls.length = 0;
    await send(submit, pageSender());
    assert.deepEqual(nativeCalls.map(({method}) => method), ['listAccounts']);
    assert.equal((await load()).draft, undefined);
    const pending = await send({action: 'pendingPageLogin'}, pageSender());
    assert.equal('password' in pending, false);
    const confirmed = {action: 'confirmedPageLogin', id: pending.id};
    tab.url = 'https://unrelated.test/home';
    documentId = 'unrelated';
    assert.equal(await send(confirmed, pageSender()), undefined);
    assert.equal((await load()).draft, undefined);
    tab.url = 'https://example.test/home';
    documentId = 'authenticated-document';
    assert.deepEqual(await send({action: 'pendingPageLogin'}, pageSender()), pending);
    const promoted = await send(confirmed, pageSender());
    assert.equal(promoted.ok, true);
    assert.deepEqual(promoted.prompt, {
      id: pending.id, title: 'example.test', username: pageLogin.username, expiresAt: promoted.prompt.expiresAt,
    });
    assert.equal((await load()).draft, undefined);
    assert.equal((await load()).inlineSavePending, true);
    assert.equal(await send(confirmed, pageSender()), undefined);
    const details = {action: 'pageSaveGroups', id: pending.id};
    assert.deepEqual(await send(details, {...pageSender(), documentId: 'other-document'}), {error: 'draftUnavailable'});
    assert.deepEqual(await send(details, pageSender()), {session, groups});
    assert.deepEqual(await send({
      action: 'savePageLogin', id: pending.id, title: 'Browser title', groupId: 'subgroup', session, username: pageLogin.username,
    }, {...pageSender(), url: 'https://example.test/sign-in'}), {ok: true});
    assert.equal(nativeCalls.at(-1).password, pageLogin.password);
    assert.equal(nativeCalls.at(-1).title, 'Browser title');
    assert.equal(nativeCalls.at(-1).groupId, 'subgroup');
    assert.equal(storage.size, 0);
    await send(submit, pageSender());
    const repeated = await send({action: 'pendingPageLogin'}, pageSender());
    assert.equal(await send({action: 'confirmedPageLogin', id: repeated.id}, pageSender()), undefined);
    assert.equal(storage.size, 0);
    assert.equal(alarms.size, 0);
    assert.equal((await load()).inlineSavePending, undefined);

    await send({...submit, password: 'c'.repeat(6)}, pageSender());
    const changed = await send({action: 'pendingPageLogin'}, pageSender());
    assert.equal((await send({action: 'confirmedPageLogin', id: changed.id}, pageSender())).prompt.username, pageLogin.username);
    await send({action: 'dismissLoginSave', id: changed.id}, pageSender());

    tab.url = 'http://example.test:8080/sign-in';
    documentId = 'http-login';
    const httpOrigin = webOrigin(tab.url);
    assert.deepEqual((await load()).saveSite, {origin: httpOrigin, blocked: false, needsHttpPermission: true});
    await send(submit, pageSender());
    assert.equal(await send({action: 'pendingPageLogin'}, pageSender()), undefined);

    grantHttp = true;
    assert.deepEqual(await send({action: 'setSavePrompts', enabled: true}), {ok: true});
    const httpTab = await load();
    assert.equal(httpTab.saveSite.needsHttpPermission, false);
    for (const action of ['fill', 'totp']) {
      const read = {action, target: httpTab.target, session, id: 'entry'};
      assert.deepEqual(await send(read), {error: 'unsupportedSite'});
    }
    assert.equal(await send({action: 'autoFill', href: tab.url}, pageSender()), undefined);
    const promptForLogin = async () => {
      await send(submit, pageSender());
      const attempt = await send({action: 'pendingPageLogin'}, pageSender());
      if (!attempt) return;
      return send({action: 'confirmedPageLogin', id: attempt.id}, pageSender());
    };
    const httpPrompt = (await promptForLogin()).prompt;
    const never = {action: 'neverSavePageLogin', id: httpPrompt.id};
    assert.deepEqual(await send(never, {...pageSender(), documentId: 'foreign'}), {error: 'draftUnavailable'});
    assert.deepEqual(await send(never, pageSender()), {ok: true});
    await import('../dist/js/background.js?after-never-save');
    assert.equal((await load()).saveSite.blocked, true);
    tab.url = 'http://example.test:8080/another-login';
    assert.equal(await promptForLogin(), undefined);
    assert.equal(storage.size, 0);

    tab.url = 'http://example.test:8081/sign-in';
    assert.deepEqual(await send({action: 'setSiteSaveBlocked', origin: httpOrigin, blocked: false}), {error: 'pageChanged'});
    const otherPort = (await promptForLogin()).prompt;
    await send({action: 'dismissLoginSave', id: otherPort.id}, pageSender());
    tab.url = 'https://example.test:8080/sign-in';
    const secureSite = (await promptForLogin()).prompt;
    await send({action: 'dismissLoginSave', id: secureSite.id}, pageSender());

    tab.url = 'http://example.test:8080/sign-in';
    assert.deepEqual(await send({action: 'setSiteSaveBlocked', origin: httpOrigin, blocked: false}), {ok: true});
    assert.equal((await load()).saveSite.blocked, false);
    const resumed = (await promptForLogin()).prompt;
    assert.deepEqual(await send({
      action: 'savePageLogin', id: resumed.id, title: 'HTTP login', groupId: 'subgroup',
      session, username: pageLogin.username,
    }, pageSender()), {ok: true});
    assert.equal(nativeCalls.at(-1).origin, httpOrigin);
    assert.equal(await promptForLogin(), undefined);

    await send({...submit, password: 'd'.repeat(6)}, pageSender());
    assert.ok(await send({action: 'pendingPageLogin'}, pageSender()));
    await send({action: 'setSavePrompts', enabled: false});
    assert.equal(storage.size, 0);
    assert.equal((await load()).draft, undefined);
  } finally {
    delete globalThis.chrome;
  }
});
