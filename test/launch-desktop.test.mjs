import assert from 'node:assert/strict';
import {test} from 'node:test';
import {hostName} from '../dist/js/protocol.js';

test('only the popup can ask the host to start KeeStone, without a pairing token', async () => {
  const id = 'fixture-extension';
  const url = `chrome-extension://${id}/popup.html`;
  const event = {addListener() {}};
  const calls = [];
  let listen;
  let reply = {ok: true};
  globalThis.chrome = {
    runtime: {
      id,
      getURL: () => url,
      onInstalled: event,
      onMessage: {addListener: (callback) => listen = callback},
      sendNativeMessage: async (host, request) => {
        calls.push({host, request});
        return reply;
      },
    },
    storage: {local: {setAccessLevel: async () => {}, get: async () => ({}), set: async () => {}}},
    scripting: {getRegisteredContentScripts: async () => []},
    alarms: {onAlarm: event},
    tabs: {onRemoved: event, onActivated: event},
    windows: {onFocusChanged: event},
    permissions: {contains: async () => false, onAdded: event, onRemoved: event},
  };

  try {
    await import('../dist/js/background.js');
    const send = (sender) => new Promise((resolve) => {
      if (!listen({action: 'launchDesktop'}, sender, resolve)) resolve(undefined);
    });
    assert.equal(await send({id, url: 'https://example.test/'}), undefined);
    assert.equal(await send({id: 'another-extension', url}), undefined);
    assert.deepEqual(calls, []);
    assert.deepEqual(await send({id, url}), {ok: true});
    assert.deepEqual(calls, [{host: hostName, request: {version: 1, method: 'launchDesktop'}}]);

    reply = {error: 'desktopUnavailable'};
    assert.deepEqual(await send({id, url}), {error: 'launchNeedsUpdate'});
    reply = {error: 'desktopLaunchFailed'};
    assert.deepEqual(await send({id, url}), reply);
  } finally {
    delete globalThis.chrome;
  }
});
