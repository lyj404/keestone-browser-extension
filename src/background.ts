import {watchGeneratedLogin} from './login-capture.js';
import {fillLogin, type FillAction, type FillResult, type LoginCredentials} from './page.js';
import {
  autoFillIntentKey, autoFillPrefix, globalAutoFillId, globalAutoFillMatch,
  hostName, httpSavePromptsId, httpSavePromptsMatch, httpsOrigin, legacyAutoFillSite,
  savePromptsId, savePromptsIntentKey, tokenPattern, webOrigin,
  type Account, type AccountOffer, type AutoFillMode, type Failure, type LoginDraft, type LoginSaveFields,
  type PageSaveGroups, type PageSavePrompt, type PopupReply, type PopupRequest, type SaveGroup, type SiteTarget,
} from './protocol.js';

const storageKey = 'connectionToken';
const autoFillEnabledKey = 'globalAutoFillEnabled';
const savePromptsEnabledKey = 'savePromptsEnabled';
const siteScriptDefaults = {matches: [globalAutoFillMatch], runAt: 'document_idle' as const, persistAcrossSessions: true};
const autoFillScript = {...siteScriptDefaults, id: globalAutoFillId, js: ['js/autofill.js']};
const savePromptsScript = {...siteScriptDefaults, id: savePromptsId, js: ['js/save-prompts.js']};
const httpSavePromptsScript = {...savePromptsScript, id: httpSavePromptsId, matches: [httpSavePromptsMatch]};
const saveScriptIds = [savePromptsId, httpSavePromptsId];
const saveBlockedPrefix = 'save-blocked:';
const storageReady = chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'});
const popupUrl = chrome.runtime.getURL('popup.html');
const autoFillsInProgress = new Set<string>();
const accountOffers = new Map<number, {target: SiteTarget; session: string; offer: AccountOffer}>();
const accountOfferLifetime = 45_000;
const draftPrefix = 'login-draft-';
const draftLifetime = 15 * 60_000;
const pendingLoginPrefix = 'pending-login-';
const pendingLoginLifetime = 2 * 60_000;
const draftOperations = new Map<string, Promise<unknown>>();
let autoFillSettings = restoreSiteFeatures().catch(() => {});

type NativeResponse = Record<string, unknown>;
type Draft = LoginCredentials & {
  id: string;
  documentId: string;
  origin: string;
  vaultId: string;
  expiresAt: number;
  inline?: boolean;
};

async function native(method: string, params: Record<string, unknown> = {}): Promise<NativeResponse> {
  await storageReady;
  const stored = (await chrome.storage.local.get(storageKey))[storageKey];
  const token = typeof stored === 'string' && tokenPattern.test(stored) ? stored : undefined;
  return sendToHost({version: 1, method, token, ...params});
}

async function sendToHost(request: Record<string, unknown>): Promise<NativeResponse> {
  try {
    const reply = await chrome.runtime.sendNativeMessage(hostName, request);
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
    const origin = webOrigin(tab.url);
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
  return tab?.id === target.tabId && !tab.pendingUrl && tab.url === target.href && webOrigin(tab.url) === target.origin;
}

async function isCurrentDocument(target: SiteTarget): Promise<boolean> {
  const current = await captureTarget();
  return !('error' in current) && current.tabId === target.tabId &&
    current.documentId === target.documentId && current.href === target.href && current.origin === target.origin;
}

async function isActiveLoginDocument(target: SiteTarget): Promise<boolean> {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  if (tab?.id !== target.tabId || tab.pendingUrl || !tab.url || webOrigin(tab.url) !== target.origin) return false;
  try {
    const [probe] = await chrome.scripting.executeScript({
      target: {tabId: target.tabId, frameIds: [0]},
      func: () => location.origin,
    });
    // SPA routing can leave the sender's URL at the original login path.
    return probe?.frameId === 0 && probe.documentId === target.documentId &&
      typeof probe.result === 'string' && webOrigin(probe.result) === target.origin;
  } catch {
    return false;
  }
}

async function runFill(
  target: SiteTarget,
  login?: LoginCredentials,
  action: FillAction = 'manual',
): Promise<FillResult> {
  if (httpsOrigin(target.href) !== target.origin) return {error: 'unsupportedSite'};
  if (!await isActive(target)) return {error: 'pageChanged'};
  try {
    const [execution] = await chrome.scripting.executeScript({
      target: {tabId: target.tabId, documentIds: [target.documentId]},
      func: fillLogin,
      args: [target.href, login ?? null, action],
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
  return {
    session: reply.session, accounts: reply.accounts, truncated: reply.truncated === true,
    vaultId: typeof reply.vaultId === 'string' ? reply.vaultId : undefined,
  };
}

function withDraft<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const next = (draftOperations.get(key) ?? Promise.resolve()).catch(() => {}).then(operation);
  draftOperations.set(key, next);
  return next.finally(() => {
    if (draftOperations.get(key) === next) draftOperations.delete(key);
  });
}

async function readDraft(key: string): Promise<Draft | undefined> {
  const draft = (await chrome.storage.session.get(key))[key] as Draft | undefined;
  if (draft && draft.expiresAt > Date.now()) return draft;
}

async function removeDraft(key: string) {
  await chrome.storage.session.remove(key);
  await chrome.alarms.clear(key);
}

async function writeDraft(key: string, draft: Draft) {
  await chrome.alarms.create(key, {when: draft.expiresAt});
  await chrome.storage.session.set({[key]: draft});
}

async function saveVaultFor(target: SiteTarget, session: string): Promise<{vaultId: string} | Failure> {
  const check = await native('listSaveGroups', {origin: target.origin, session, offset: 0});
  if (check.error === 'invalidRequest') return {error: 'unsupportedVersion'};
  const error = failure(check);
  if (error) return error;
  if (!Array.isArray(check.groups) || typeof check.vaultId !== 'string') return {error: 'transportError'};
  return {vaultId: check.vaultId};
}

function isSaveGroup(value: unknown): value is SaveGroup {
  if (!value || typeof value !== 'object') return false;
  const group = value as Record<string, unknown>;
  return typeof group.id === 'string' && typeof group.label === 'string';
}

async function groupsForDraft(draft: Draft, session: string, vaultId?: string): Promise<SaveGroup[] | Failure> {
  if (draft.vaultId !== vaultId) return {error: 'draftVaultChanged'};
  const groups: SaveGroup[] = [];
  let offset = 0;
  for (;;) {
    const reply = await native('listSaveGroups', {origin: draft.origin, session, offset});
    if (typeof reply.error === 'string') {
      return {error: reply.error === 'invalidRequest' ? 'unsupportedVersion' : reply.error};
    }
    if (reply.vaultId !== vaultId) return {error: 'draftVaultChanged'};
    if (!Array.isArray(reply.groups) || !reply.groups.every(isSaveGroup)) {
      return {error: 'transportError'};
    }
    groups.push(...reply.groups);
    if (reply.nextOffset === undefined) return groups;
    if (reply.nextOffset !== groups.length || reply.nextOffset <= offset) {
      return {error: 'transportError'};
    }
    offset = reply.nextOffset;
  }
}

async function draftFor(
  target: SiteTarget, session: string, vaultId?: string,
): Promise<{draft?: LoginDraft; inlineSavePending?: boolean}> {
  const draft = await readDraft(draftPrefix + target.tabId);
  if (draft?.origin !== target.origin) return {};
  if (draft.inline && !await canPromptForLogin(target.origin)) return {};
  if (draft.inline && draft.documentId === target.documentId) return {inlineSavePending: true};
  const {id, username} = draft;
  const groups = await groupsForDraft(draft, session, vaultId);
  return {draft: Array.isArray(groups) ? {id, username, groups} : {id, username, ...groups}};
}

async function persistLogin(draft: Draft, fields: LoginSaveFields): Promise<{ok: true} | Failure> {
  const {session, groupId, title, username} = fields;
  const reply = await native('saveLogin', {
    origin: draft.origin, session, vaultId: draft.vaultId, groupId, title, username, password: draft.password,
  });
  return reply.ok === true ? {ok: true} : (failure(reply) ?? {error: 'transportError'});
}

async function generateForSite(
  request: Extract<PopupRequest, {action: 'generateForSite'}>,
): Promise<PopupReply> {
  const {target, session} = request;
  const key = draftPrefix + target.tabId;
  return withDraft(key, async () => {
    if (!await isCurrentDocument(target)) return {error: 'pageChanged'};
    const {documentId, origin} = target;
    if ((await readDraft(key))?.origin === origin) return {error: 'draftExists'};
    const vault = await saveVaultFor(target, session);
    if ('error' in vault) return vault;

    const reply = await native('generatePassword', {...request.options});
    if (typeof reply.password !== 'string') return failure(reply) ?? {error: 'transportError'};
    const password = reply.password;
    if (!await isCurrentDocument(target)) return {error: 'pageChanged'};
    const id = crypto.randomUUID();
    const expiresAt = Date.now() + draftLifetime;
    await writeDraft(key, {id, documentId, origin, vaultId: vault.vaultId, expiresAt, username: '', password});
    try {
      await chrome.scripting.executeScript({
        target: {tabId: target.tabId, documentIds: [documentId]},
        func: watchGeneratedLogin,
        args: [target.href, id, password, expiresAt],
      });
    } catch {
      // The draft can still be saved with a manually entered username.
    }
    return {password};
  });
}

async function handleLoginReminder(
  request: LoginReminderRequest,
  sender: chrome.runtime.MessageSender,
) {
  const {tab, frameId, documentId, url} = sender;
  if (frameId !== 0 || tab?.id === undefined || tab.incognito || !documentId || !url ||
      (sender.documentLifecycle && sender.documentLifecycle !== 'active')) return;
  const origin = webOrigin(url);
  if (!origin) return;
  const tabId = tab.id;
  const key = draftPrefix + tabId;
  const pendingKey = pendingLoginPrefix + tabId;
  return withDraft(key, async () => {
    const existing = await readDraft(key);
    if (request.action === 'pageLoginSubmitted') {
      const {username, password} = request;
      if (existing?.origin === origin || !await canPromptForLogin(origin) ||
          typeof username !== 'string' || !username.trim() || username.length > 256 ||
          typeof password !== 'string' || !password || password.length > 1024) return;
      await removeDraft(pendingKey);
      const matches = await accountsFor({tabId, documentId, origin, href: url});
      if ('error' in matches || !matches.vaultId || !await canPromptForLogin(origin)) return;
      await writeDraft(pendingKey, {
        id: crypto.randomUUID(), documentId, origin, vaultId: matches.vaultId,
        expiresAt: Date.now() + pendingLoginLifetime, username, password,
      });
      if (!await canPromptForLogin(origin)) {
        await removeDraft(pendingKey);
        return;
      }
      // A fast navigation can start the new document before the request above finishes.
      void chrome.tabs.sendMessage(tabId, {action: 'watchPageLogin'}, {frameId: 0}).catch(() => {});
      return;
    }
    if (request.action === 'pendingPageLogin' || request.action === 'confirmedPageLogin') {
      if (!await canPromptForLogin(origin)) return;
      const pending = await readDraft(pendingKey);
      if (!pending || pending.origin !== origin) return;
      if (request.action === 'pendingPageLogin') return {id: pending.id, expiresAt: pending.expiresAt};
      if (pending.id !== request.id) return;
      await removeDraft(pendingKey);
      if (existing?.origin === origin) return;
      const check = await native('checkSavedLogin', {
        origin, vaultId: pending.vaultId, username: pending.username, password: pending.password,
      });
      // Older desktop builds do not support checking a submitted login.
      if (check.saved !== false && check.error !== 'invalidRequest') return;
      if (!await canPromptForLogin(origin)) return;
      if (pending.expiresAt <= Date.now()) return;
      const expiresAt = Date.now() + draftLifetime;
      await writeDraft(key, {...pending, documentId, expiresAt, inline: true});
      if (!await canPromptForLogin(origin)) {
        await removeDraft(key);
        return;
      }
      const prompt: PageSavePrompt = {id: pending.id, expiresAt, title: new URL(url).hostname, username: pending.username};
      return {ok: true, prompt};
    }
    if (existing?.id !== request.id || !existing.inline ||
        existing.documentId !== documentId || existing.origin !== origin) return {error: 'draftUnavailable'};
    const target = {tabId, documentId, origin, href: url};
    if (request.action === 'dismissLoginSave' || request.action === 'neverSavePageLogin') {
      if (request.action === 'neverSavePageLogin') {
        if (!await isActiveLoginDocument(target)) return {error: 'pageChanged'};
        await setSiteSaveBlocked(origin, true);
      }
      await removeDraft(key);
      return {ok: true};
    }
    if (!await canPromptForLogin(origin)) return {error: 'draftUnavailable'};
    if (request.action === 'pageSaveGroups') {
      const matches = await accountsFor(target);
      if ('error' in matches) return matches;
      const groups = await groupsForDraft(existing, matches.session, matches.vaultId);
      if (!Array.isArray(groups)) return groups;
      const result: PageSaveGroups = {session: matches.session, groups};
      return result;
    }
    if (!await isActiveLoginDocument(target)) return {error: 'pageChanged'};
    const result = await persistLogin(existing, request);
    if ('ok' in result) await removeDraft(key);
    return result;
  });
}

async function updateDraft(request: Extract<PopupRequest, {action: 'saveLogin' | 'discardLogin'}>): Promise<PopupReply> {
  const {target, draftId} = request;
  const key = draftPrefix + target.tabId;
  return withDraft(key, async () => {
    if (!await isCurrentDocument(target)) return {error: 'pageChanged'};
    const draft = await readDraft(key);
    if (draft?.id !== draftId || draft.origin !== target.origin) return {error: 'draftUnavailable'};
    if (request.action === 'saveLogin') {
      if (draft.inline && !await canPromptForLogin(target.origin)) return {error: 'draftUnavailable'};
      const result = await persistLogin(draft, request);
      if ('error' in result) return result;
    }
    await removeDraft(key);
    return {ok: true};
  });
}

async function captureGeneratedLogin(
  request: {id: string; username: string},
  sender: chrome.runtime.MessageSender,
) {
  const {tab, frameId, documentId, url} = sender;
  if (frameId !== 0 || tab?.id === undefined || tab.incognito || !documentId || !url) return;
  const origin = webOrigin(url);
  const {username} = request;
  if (!origin || typeof username !== 'string' || !username.trim() || username.length > 256) return;
  const key = draftPrefix + tab.id;
  await withDraft(key, async () => {
    const draft = await readDraft(key);
    if (draft?.id !== request.id || draft.documentId !== documentId || draft.origin !== origin) return;
    await chrome.storage.session.set({[key]: {...draft, username}});
  });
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

async function watchCurrentTab(file = 'js/autofill.js') {
  const target = await captureTarget();
  if ('error' in target) return;
  if (file === 'js/save-prompts.js' ? !await canPromptForLogin(target.origin) : !httpsOrigin(target.href)) return;
  try {
    await chrome.scripting.executeScript({
      target: {tabId: target.tabId, documentIds: [target.documentId]},
      files: [file],
    });
    if (file === 'js/save-prompts.js') {
      await chrome.tabs.sendMessage(target.tabId, {action: 'watchPageLogin'}, {documentId: target.documentId});
    }
  } catch {
    // The document has closed or navigated. New pages use the registration.
  }
}

async function restoreSiteFeatures() {
  await storageReady;
  const [settings, scripts, permitted] = await Promise.all([
    chrome.storage.local.get([autoFillEnabledKey, savePromptsEnabledKey]),
    chrome.scripting.getRegisteredContentScripts(),
    chrome.permissions.contains({origins: [globalAutoFillMatch]}),
  ]);
  for (const [key, script] of [[autoFillEnabledKey, autoFillScript], [savePromptsEnabledKey, savePromptsScript]] as const) {
    const registered = scripts.some(({id}) => id === script.id);
    const saved = settings[key];
    // Older versions used the script registration itself as the setting.
    const enabled = permitted && (typeof saved === 'boolean' ? saved : registered);
    if (saved !== enabled) await chrome.storage.local.set({[key]: enabled});
    if (enabled && !registered) await chrome.scripting.registerContentScripts([script]);
    if (!enabled && registered) await chrome.scripting.unregisterContentScripts({ids: [script.id]});
    if (script.id === savePromptsId) await syncHttpSaveScript(enabled, scripts);
  }
}

async function updateAutoFill(enabled: boolean): Promise<PopupReply> {
  const scripts = (await chrome.scripting.getRegisteredContentScripts())
    .filter((script) => script.id.startsWith(autoFillPrefix));
  if (enabled) {
    if (!await chrome.permissions.contains({origins: [globalAutoFillMatch]})) {
      return {error: 'autoFillPermissionDenied'};
    }
    await chrome.storage.local.set({[autoFillEnabledKey]: true});
    if (!scripts.some((script) => script.id === globalAutoFillId)) {
      await chrome.scripting.registerContentScripts([autoFillScript]);
    }
    const retired = scripts.filter((script) => script.id !== globalAutoFillId).map((script) => script.id);
    if (retired.length) await chrome.scripting.unregisterContentScripts({ids: retired});
    await watchCurrentTab();
  } else {
    await chrome.storage.local.set({[autoFillEnabledKey]: false});
    accountOffers.clear();
    if (scripts.length) await chrome.scripting.unregisterContentScripts({ids: scripts.map((script) => script.id)});
    const grants = (await chrome.permissions.getAll()).origins?.filter((origin) => origin.startsWith('https://'));
    if (grants?.length && !await savePromptsEnabled()) await chrome.permissions.remove({origins: grants});
    await chrome.storage.session.remove(autoFillIntentKey);
  }
  return {ok: true};
}

function setAutoFill(enabled: boolean): Promise<PopupReply> {
  const setting = autoFillSettings.then(() => updateAutoFill(enabled));
  autoFillSettings = setting.then(() => {}, () => {});
  return setting;
}

async function savePromptsEnabled(origin = 'https://') {
  const ids = origin.startsWith('http://') ? saveScriptIds : [savePromptsId];
  const origins = ids.length === 2 ? [globalAutoFillMatch, httpSavePromptsMatch] : [globalAutoFillMatch];
  const scripts = await chrome.scripting.getRegisteredContentScripts({ids});
  return ids.every((id) => scripts.some((script) => script.id === id)) &&
    await chrome.permissions.contains({origins});
}

async function syncHttpSaveScript(enabled: boolean, scripts: chrome.scripting.RegisteredContentScript[]) {
  const registered = scripts.some(({id}) => id === httpSavePromptsId);
  const allowed = enabled && await chrome.permissions.contains({origins: [httpSavePromptsMatch]});
  if (allowed && !registered) await chrome.scripting.registerContentScripts([httpSavePromptsScript]);
  if (!allowed && registered) await chrome.scripting.unregisterContentScripts({ids: [httpSavePromptsId]});
}

async function isSiteSaveBlocked(origin: string) {
  const key = saveBlockedPrefix + origin;
  return (await chrome.storage.local.get(key))[key] === true;
}

async function canPromptForLogin(origin: string) {
  return await savePromptsEnabled(origin) && !await isSiteSaveBlocked(origin);
}

async function currentWebOrigin() {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  return tab?.url && !tab.pendingUrl && !tab.incognito ? webOrigin(tab.url) : null;
}

async function setSiteSaveBlocked(origin: string, blocked: boolean) {
  const key = saveBlockedPrefix + origin;
  if (blocked) {
    await chrome.storage.local.set({[key]: true});
    void clearPendingLogins(origin).catch(() => {});
  } else {
    await chrome.storage.local.remove(key);
    await watchCurrentTab('js/save-prompts.js');
  }
  return {ok: true} as const;
}

async function clearPendingLogins(scope?: string) {
  const inScope = (origin: string | null) => !scope || origin === scope ||
    (scope === 'http://' && origin?.startsWith(scope));
  const values = await chrome.storage.session.get(null);
  await Promise.all(Object.entries(values).map(async ([key, value]) => {
    const draft = value as Draft | undefined;
    if (!draft || !inScope(draft.origin)) return;
    const pending = key.startsWith(pendingLoginPrefix);
    if (!pending && !(key.startsWith(draftPrefix) && draft.inline)) return;
    const lockKey = pending ? draftPrefix + key.slice(pendingLoginPrefix.length) : key;
    await withDraft(lockKey, async () => {
      const current = (await chrome.storage.session.get(key))[key] as Draft | undefined;
      if (current?.id === draft.id) await removeDraft(key);
    });
  }));
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.map(({id, url}) => id === undefined || !inScope(url ? webOrigin(url) : null)
    ? undefined : chrome.tabs.sendMessage(id, {action: 'stopPageLoginWatch', scope}, {frameId: 0}).catch(() => {})));
}

function setSavePrompts(enabled: boolean): Promise<PopupReply> {
  const setting = autoFillSettings.then(async (): Promise<PopupReply> => {
    const scripts = await chrome.scripting.getRegisteredContentScripts({ids: saveScriptIds});
    if (enabled) {
      if (!await chrome.permissions.contains({origins: [globalAutoFillMatch]})) {
        return {error: 'savePromptsPermissionDenied'};
      }
      await chrome.storage.local.set({[savePromptsEnabledKey]: true});
      if (!scripts.some(({id}) => id === savePromptsId)) {
        await chrome.scripting.registerContentScripts([savePromptsScript]);
      }
      await syncHttpSaveScript(true, scripts);
      await watchCurrentTab('js/save-prompts.js');
    } else {
      await chrome.storage.local.set({[savePromptsEnabledKey]: false});
      if (scripts.length) await chrome.scripting.unregisterContentScripts({ids: scripts.map(({id}) => id)});
      await clearPendingLogins();
      await chrome.permissions.remove({origins: [httpSavePromptsMatch]});
      if (await autoFillMode() === 'off') {
        await chrome.permissions.remove({origins: [globalAutoFillMatch]});
      }
    }
    return {ok: true};
  });
  autoFillSettings = setting.then(() => {}, () => {});
  return setting;
}

async function offerAccounts(target: SiteTarget): Promise<{waitForFocus?: true}> {
  if (autoFillsInProgress.has(target.documentId)) return {};
  autoFillsInProgress.add(target.documentId);
  try {
    accountOffers.delete(target.tabId);
    if (!await autoFillEnabled(target) || 'error' in await runFill(target, undefined, 'probe')) return {};
    const matches = await accountsFor(target);
    if ('error' in matches || !matches.accounts.length) return {waitForFocus: true};
    if (!await autoFillEnabled(target)) return {};
    const offer: AccountOffer = {
      id: crypto.randomUUID(),
      accounts: matches.accounts.map(({id, title, username}) => ({id, title, username})),
      expiresAt: Date.now() + accountOfferLifetime,
      truncated: matches.truncated,
    };
    accountOffers.set(target.tabId, {target, session: matches.session, offer});
    if ('error' in await runFill(target, undefined, {offer})) accountOffers.delete(target.tabId);
    return {waitForFocus: true};
  } finally {
    autoFillsInProgress.delete(target.documentId);
  }
}

async function selectAccount(target: SiteTarget, offerId: string, accountId: string): Promise<{filled: boolean}> {
  const pending = accountOffers.get(target.tabId);
  if (!pending || pending.target.documentId !== target.documentId || pending.target.href !== target.href ||
      pending.offer.id !== offerId || pending.offer.expiresAt <= Date.now() ||
      !pending.offer.accounts.some((account) => account.id === accountId) ||
      autoFillsInProgress.has(target.documentId)) {
    return {filled: false};
  }
  accountOffers.delete(target.tabId);
  autoFillsInProgress.add(target.documentId);
  try {
    const action = {selection: offerId};
    if (!await autoFillEnabled(target) || 'error' in await runFill(target, undefined, action)) return {filled: false};
    const reply = await native('getLogin', {origin: target.origin, id: accountId, session: pending.session});
    if (typeof reply.username !== 'string' || typeof reply.password !== 'string' ||
        !await autoFillEnabled(target)) return {filled: false};
    return {filled: 'ok' in await runFill(target, {username: reply.username, password: reply.password}, action)};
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
  const {vaultId, ...site} = matches;
  const draft = await draftFor(target, site.session, vaultId);
  return {status: 'ready', target, ...site, ...draft};
}

async function handle(request: PopupRequest): Promise<PopupReply> {
  switch (request.action) {
    case 'load': {
      await autoFillSettings;
      const [reply, mode, savePrompts, origin] = await Promise.all([
        load(), autoFillMode(), savePromptsEnabled(), currentWebOrigin(),
      ]);
      const settings = {...reply, autoFillMode: mode, savePrompts};
      if (!origin) return settings;
      const [blocked, needsHttpPermission] = await Promise.all([
        isSiteSaveBlocked(origin),
        origin.startsWith('http://') ? chrome.permissions.contains({origins: [httpSavePromptsMatch]}).then((granted) => !granted) : false,
      ]);
      return {...settings, saveSite: {origin, blocked, needsHttpPermission}};
    }
    case 'launchDesktop': {
      const reply = await sendToHost({version: 1, method: 'launchDesktop'});
      if (reply.ok === true) return {ok: true};
      // Older hosts relay the new method to the desktop instead of handling it.
      if (reply.error === 'desktopUnavailable' || reply.error === 'unpaired' ||
          reply.error === 'disabled' || reply.error === 'invalidRequest') {
        return {error: 'launchNeedsUpdate'};
      }
      return failure(reply) ?? {error: 'transportError'};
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
    case 'generateForSite':
      return generateForSite(request);
    case 'setSavePrompts':
      return setSavePrompts(request.enabled);
    case 'setSiteSaveBlocked':
      if (typeof request.blocked !== 'boolean' || typeof request.origin !== 'string' ||
          await currentWebOrigin() !== request.origin) {
        return {error: 'pageChanged'};
      }
      return setSiteSaveBlocked(request.origin, request.blocked);
    case 'saveLogin':
    case 'discardLogin':
      return updateDraft(request);
    case 'setAutoFill':
      return setAutoFill(request.enabled);
    case 'fill':
    case 'totp': {
      const {target, id, session} = request;
      if (httpsOrigin(target.href) !== target.origin) return {error: 'unsupportedSite'};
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

type LoginReminderRequest =
  | {action: 'pageLoginSubmitted'; username: string; password: string}
  | {action: 'pendingPageLogin'}
  | {action: 'confirmedPageLogin'; id: string}
  | {action: 'pageSaveGroups'; id: string}
  | ({action: 'savePageLogin'; id: string} & LoginSaveFields)
  | {action: 'dismissLoginSave'; id: string}
  | {action: 'neverSavePageLogin'; id: string};

type ContentRequest = LoginReminderRequest
  | {action: 'autoFill'; href: string}
  | {action: 'selectAccount'; href: string; offerId: string; accountId: string}
  | {action: 'captureGeneratedLogin'; id: string; username: string};

chrome.runtime.onMessage.addListener((request: PopupRequest | ContentRequest, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !request) return;
  if (request.action === 'autoFill' || request.action === 'selectAccount') {
    const {tab, frameId, documentId, url} = sender;
    if (frameId !== 0 || tab?.id === undefined || tab.incognito || !documentId || !url || url !== request.href) return;
    const origin = httpsOrigin(url);
    if (!origin) return;
    const target = {tabId: tab.id, documentId, href: url, origin};
    if (request.action === 'autoFill') {
      void offerAccounts(target).then(respond, () => respond({}));
    } else {
      void selectAccount(target, request.offerId, request.accountId).then(respond, () => respond({filled: false}));
    }
    return true;
  }
  if (request.action === 'captureGeneratedLogin') {
    void captureGeneratedLogin(request, sender).then(() => respond(), () => respond());
    return true;
  }
  if (request.action === 'pageLoginSubmitted' || request.action === 'pendingPageLogin' ||
      request.action === 'confirmedPageLogin' || request.action === 'pageSaveGroups' || request.action === 'savePageLogin' ||
      request.action === 'dismissLoginSave' || request.action === 'neverSavePageLogin') {
    void handleLoginReminder(request, sender).then(respond, () => respond());
    return true;
  }
  if (sender.url !== popupUrl) return;
  void handle(request).then(respond, () => respond({error: 'internalError'}));
  return true;
});

chrome.alarms.onAlarm.addListener(({name}) => {
  const key = name.startsWith(pendingLoginPrefix) ? draftPrefix + name.slice(pendingLoginPrefix.length) : name;
  if (!key.startsWith(draftPrefix)) return;
  void withDraft(key, async () => {
    const draft = await readDraft(name);
    if (draft) await chrome.alarms.create(name, {when: draft.expiresAt});
    else await removeDraft(name);
  }).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  accountOffers.delete(tabId);
  const key = draftPrefix + tabId;
  void withDraft(key, async () => {
    await removeDraft(key);
    await removeDraft(pendingLoginPrefix + tabId);
  }).catch(() => {});
});

// Pages that were already open when global autofill was enabled are not
// covered by the dynamic registration until they next navigate.
function watchLoadedTab() {
  void autoFillSettings.then(async () => {
    const [mode, saving] = await Promise.all([autoFillMode(), savePromptsEnabled()]);
    if (mode === 'global') await watchCurrentTab();
    if (saving) await watchCurrentTab('js/save-prompts.js');
  }).catch(() => {});
}

chrome.runtime.onInstalled.addListener(watchLoadedTab);
chrome.tabs.onActivated.addListener(watchLoadedTab);
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) watchLoadedTab();
});

// The permission prompt may dismiss the popup before its promise resolves.
// Finish only the setup initiated by that popup's explicit button click.
chrome.permissions.onAdded.addListener(({origins}) => {
  if (!origins?.some((origin) => origin === globalAutoFillMatch || origin === httpSavePromptsMatch)) return;
  for (const [key, enable] of [[autoFillIntentKey, setAutoFill], [savePromptsIntentKey, setSavePrompts]] as const) {
    if (key === autoFillIntentKey && !origins.includes(globalAutoFillMatch)) continue;
    void chrome.storage.session.get(key).then(async (values) => {
      const expiresAt = values[key];
      if (typeof expiresAt !== 'number' || expiresAt < Date.now()) return;
      await enable(true);
      await chrome.storage.session.remove(key);
    }).catch(() => {});
  }
});

chrome.permissions.onRemoved.addListener(() => {
  autoFillSettings = autoFillSettings.then(async () => {
    if (!await chrome.permissions.contains({origins: [globalAutoFillMatch]})) {
      await chrome.storage.local.set({[autoFillEnabledKey]: false, [savePromptsEnabledKey]: false});
    }
    const scripts = await chrome.scripting.getRegisteredContentScripts();
    for (const script of scripts) {
      if ((script.id.startsWith(autoFillPrefix) || saveScriptIds.includes(script.id)) && script.matches &&
          !await chrome.permissions.contains({
            origins: script.id === httpSavePromptsId ? [globalAutoFillMatch, ...script.matches] : script.matches,
          })) {
        await chrome.scripting.unregisterContentScripts({ids: [script.id]});
        if (script.id === savePromptsId) await clearPendingLogins();
        if (script.id === httpSavePromptsId) await clearPendingLogins('http://');
      }
    }
  }).catch(() => {});
});
