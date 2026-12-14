import {fillLogin} from './page.js';
import {
  autoFillIntentKey, autoFillPrefix, globalAutoFillId, globalAutoFillMatch,
  hostName, httpsOrigin, legacyAutoFillSite, tokenPattern,
  type Account, type AutoFillMode, type Failure, type PopupReply, type PopupRequest, type SiteTarget,
} from './protocol.js';

const storageKey = 'connectionToken';
const storageReady = chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'});
const popupUrl = chrome.runtime.getURL('popup.html');
const autoFillsInProgress = new Set<string>();
let autoFillSettings = Promise.resolve();

type NativeResponse = Record<string, unknown>;

async function native(method: string, params: Record<string, unknown> = {}): Promise<NativeResponse> {
  await storageReady;
  const stored = (await chrome.storage.local.get(storageKey))[storageKey];
  const token = typeof stored === 'string' && tokenPattern.test(stored) ? stored : undefined;
  try {
    const reply = await chrome.runtime.sendNativeMessage(hostName, {version: 1, method, token, ...params});
    if (!reply || typeof reply !== 'object' || Array.isArray(reply)) return {error: 'transportError'};
    return reply;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {error: /specified native messaging host not found/i.test(message) ? 'hostMissing' : 'transportError'};
  }
}

function failure(reply: NativeResponse): Failure | undefined {
  return typeof reply.error === 'string' ? {error: reply.error} : undefined;
}

function isAccount(value: unknown): value is Account {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.id === 'string' && typeof entry.title === 'string' &&
    typeof entry.username === 'string' && typeof entry.hasTotp === 'boolean';
}

async function captureTarget(): Promise<SiteTarget | Failure> {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  if (tab?.id === undefined || !tab.url || tab.pendingUrl) return {error: 'unsupportedSite'};
  try {
    const origin = httpsOrigin(tab.url);
    if (!origin) return {error: 'unsupportedSite'};
    const [probe] = await chrome.scripting.executeScript({
      target: {tabId: tab.id, frameIds: [0]},
      func: () => window.top === window ? location.href : null,
    });
    if (!probe?.documentId || probe.result !== tab.url || probe.frameId !== 0) return {error: 'pageChanged'};
    return {tabId: tab.id, documentId: probe.documentId, href: tab.url, origin};
  } catch {
    return {error: 'unsupportedSite'};
  }
}

async function isActive(target: SiteTarget): Promise<boolean> {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  return tab?.id === target.tabId && !tab.pendingUrl && tab.url === target.href && httpsOrigin(tab.url) === target.origin;
}

async function isCurrentDocument(target: SiteTarget): Promise<boolean> {
  const current = await captureTarget();
  return !('error' in current) && current.tabId === target.tabId &&
    current.documentId === target.documentId && current.href === target.href;
}

async function runFill(
  target: SiteTarget,
  login?: {username: string; password: string},
  automatic = false,
): Promise<{ok: true} | Failure> {
  if (!await isActive(target)) return {error: 'pageChanged'};
  try {
    const [execution] = await chrome.scripting.executeScript({
      target: {tabId: target.tabId, documentIds: [target.documentId]},
      func: fillLogin,
      args: [target.href, login ?? null, automatic],
    });
    return execution?.frameId === 0 ? execution.result ?? {error: 'pageChanged'} : {error: 'pageChanged'};
  } catch {
    return {error: 'pageChanged'};
  }
}

async function accountsFor(target: SiteTarget) {
  const reply = await native('listAccounts', {origin: target.origin});
  const error = failure(reply);
  if (error) return error;
  if (!Array.isArray(reply.accounts) || !reply.accounts.every(isAccount) || typeof reply.session !== 'string') {
    return {error: 'transportError'};
  }
  return {session: reply.session, accounts: reply.accounts, truncated: reply.truncated === true};
}

async function autoFillEnabled(target: SiteTarget): Promise<boolean> {
  if (httpsOrigin(target.href) !== target.origin) return false;
  const legacy = legacyAutoFillSite(target.href);
  const ids = legacy ? [globalAutoFillId, legacy.id] : [globalAutoFillId];
  const scripts = await chrome.scripting.getRegisteredContentScripts({ids});
  if (scripts.some((script) => script.id === globalAutoFillId) &&
      await chrome.permissions.contains({origins: [globalAutoFillMatch]})) {
    return true;
  }
  return Boolean(legacy && scripts.some((script) => script.id === legacy.id) &&
    await chrome.permissions.contains({origins: [legacy.match]}));
}

async function autoFillMode(): Promise<AutoFillMode> {
  const scripts = await chrome.scripting.getRegisteredContentScripts();
  if (scripts.some((script) => script.id === globalAutoFillId) &&
      await chrome.permissions.contains({origins: [globalAutoFillMatch]})) {
    return 'global';
  }
  return scripts.some((script) => script.id !== globalAutoFillId && script.id.startsWith(autoFillPrefix))
    ? 'sites' : 'off';
}

async function watchCurrentTab() {
  const target = await captureTarget();
  if ('error' in target) return;
  try {
    await chrome.scripting.executeScript({
      target: {tabId: target.tabId, documentIds: [target.documentId]},
      files: ['js/autofill.js'],
    });
  } catch {
    // The document has closed or navigated. New pages use the registration.
  }
}

async function updateAutoFill(enabled: boolean): Promise<PopupReply> {
  const scripts = (await chrome.scripting.getRegisteredContentScripts())
    .filter((script) => script.id.startsWith(autoFillPrefix));
  if (enabled) {
    if (!await chrome.permissions.contains({origins: [globalAutoFillMatch]})) {
      return {error: 'autoFillPermissionDenied'};
    }
    if (!scripts.some((script) => script.id === globalAutoFillId)) {
      await chrome.scripting.registerContentScripts([{
        id: globalAutoFillId,
        matches: [globalAutoFillMatch],
        js: ['js/autofill.js'],
        runAt: 'document_idle',
        persistAcrossSessions: true,
      }]);
    }
    const retired = scripts.filter((script) => script.id !== globalAutoFillId).map((script) => script.id);
    if (retired.length) await chrome.scripting.unregisterContentScripts({ids: retired});
    await watchCurrentTab();
  } else {
    if (scripts.length) await chrome.scripting.unregisterContentScripts({ids: scripts.map((script) => script.id)});
    const grants = (await chrome.permissions.getAll()).origins?.filter((origin) => origin.startsWith('https://'));
    if (grants?.length) await chrome.permissions.remove({origins: grants});
    await chrome.storage.session.remove(autoFillIntentKey);
  }
  return {ok: true};
}

function setAutoFill(enabled: boolean): Promise<PopupReply> {
  const setting = autoFillSettings.then(() => updateAutoFill(enabled));
  autoFillSettings = setting.then(() => {}, () => {});
  return setting;
}

async function autoFill(target: SiteTarget): Promise<{filled: boolean; waitForFocus?: boolean}> {
  if (autoFillsInProgress.has(target.documentId)) return {filled: false};
  autoFillsInProgress.add(target.documentId);
  try {
    if (!await autoFillEnabled(target) || !('ok' in await runFill(target, undefined, true))) {
      return {filled: false};
    }
    const matches = await accountsFor(target);
    if ('error' in matches) return {filled: false, waitForFocus: true};
    if (matches.truncated || matches.accounts.length !== 1) {
      return {filled: false, waitForFocus: true};
    }
    if (!await isActive(target) || !await autoFillEnabled(target)) {
      return {filled: false};
    }
    const reply = await native('getLogin', {
      origin: target.origin, id: matches.accounts[0].id, session: matches.session,
    });
    if (typeof reply.username !== 'string' || typeof reply.password !== 'string' ||
        !await autoFillEnabled(target)) {
      return {filled: false};
    }
    return {filled: 'ok' in await runFill(target, {username: reply.username, password: reply.password}, true)};
  } finally {
    autoFillsInProgress.delete(target.documentId);
  }
}

async function load(): Promise<PopupReply> {
  const status = await native('status');
  const statusFailure = failure(status);
  if (statusFailure) return statusFailure;
  if (status.status !== 'locked' && status.status !== 'ready') return {error: 'transportError'};
  if (status.status === 'locked') return {status: 'locked'};
  const target = await captureTarget();
  if ('error' in target) return {status: 'ready', siteError: target.error};
  if (!await isActive(target)) return {status: 'ready', siteError: 'pageChanged'};
  const matches = await accountsFor(target);
  if ('error' in matches) return matches;
  return {status: 'ready', target, ...matches};
}

async function handle(request: PopupRequest): Promise<PopupReply> {
  switch (request.action) {
    case 'load': {
      const [reply, mode] = await Promise.all([load(), autoFillMode()]);
      return {...reply, autoFillMode: mode};
    }
    case 'pair': {
      if (!tokenPattern.test(request.code)) return {error: 'invalidPairingCode'};
      const reply = await native('pair', {code: request.code});
      const error = failure(reply);
      if (error) return error;
      if (typeof reply.token !== 'string' || !tokenPattern.test(reply.token)) return {error: 'transportError'};
      await chrome.storage.local.set({[storageKey]: reply.token});
      return {ok: true};
    }
    case 'generate': {
      const reply = await native('generatePassword', {...request.options});
      return failure(reply) ?? (typeof reply.password === 'string' ? {password: reply.password} : {error: 'transportError'});
    }
    case 'setAutoFill':
      return setAutoFill(request.enabled);
    case 'fill':
    case 'totp': {
      const {target, id, session} = request;
      if (!await isActive(target)) return {error: 'pageChanged'};
      if (request.action === 'fill') {
        const probe = await runFill(target);
        if ('error' in probe) return probe;
      } else if (!await isCurrentDocument(target)) {
        return {error: 'pageChanged'};
      }
      const reply = await native(request.action === 'fill' ? 'getLogin' : 'getTotp', {origin: target.origin, id, session});
      const error = failure(reply);
      if (error) return error;
      if (request.action === 'fill') {
        if (typeof reply.username !== 'string' || typeof reply.password !== 'string') return {error: 'transportError'};
        return runFill(target, {username: reply.username, password: reply.password});
      }
      if (!await isCurrentDocument(target)) return {error: 'pageChanged'};
      return typeof reply.code === 'string' && typeof reply.expiresAt === 'number'
        ? {code: reply.code, expiresAt: reply.expiresAt}
        : {error: 'transportError'};
    }
  }
}

chrome.runtime.onMessage.addListener((request: PopupRequest | {action: 'autoFill'; href: string}, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !request) return;
  if (request.action === 'autoFill') {
    const {tab, frameId, documentId, url} = sender;
    if (frameId !== 0 || tab?.id === undefined || tab.incognito || !documentId || !url || url !== request.href) return;
    const origin = httpsOrigin(url);
    if (!origin) return;
    void autoFill({tabId: tab.id, documentId, href: url, origin}).then(respond, () => respond({filled: false}));
    return true;
  }
  if (sender.url !== popupUrl) return;
  void handle(request).then(respond, () => respond({error: 'internalError'}));
  return true;
});

// Pages that were already open when global autofill was enabled are not
// covered by the dynamic registration until they next navigate.
function watchLoadedTab() {
  void autoFillMode().then((mode) => {
    if (mode === 'global') return watchCurrentTab();
  }).catch(() => {});
}

chrome.tabs.onActivated.addListener(watchLoadedTab);
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) watchLoadedTab();
});

// The permission prompt may dismiss the popup before its promise resolves.
// Finish only the setup initiated by that popup's explicit button click.
chrome.permissions.onAdded.addListener(({origins}) => {
  if (!origins?.includes(globalAutoFillMatch)) return;
  void chrome.storage.session.get(autoFillIntentKey).then(async (values) => {
    const expiresAt = values[autoFillIntentKey];
    if (typeof expiresAt !== 'number' || expiresAt < Date.now()) return;
    await setAutoFill(true);
    await chrome.storage.session.remove(autoFillIntentKey);
  }).catch(() => {});
});

chrome.permissions.onRemoved.addListener(() => {
  autoFillSettings = autoFillSettings.then(async () => {
    const scripts = await chrome.scripting.getRegisteredContentScripts();
    for (const script of scripts) {
      if (script.id.startsWith(autoFillPrefix) && script.matches &&
          !await chrome.permissions.contains({origins: script.matches})) {
        await chrome.scripting.unregisterContentScripts({ids: [script.id]});
      }
    }
  }).catch(() => {});
});
