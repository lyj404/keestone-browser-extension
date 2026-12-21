import {
  autoFillIntentKey, globalAutoFillMatch, httpSavePromptsMatch, savePromptsIntentKey,
  type AutoFillMode, type LoadResult, type LoginDraft, type PopupReply, type PopupRequest, type SaveSite, type SiteTarget,
} from './protocol.js';

const text = (key: string, substitutions?: string | string[]) =>
  chrome.i18n.getMessage(key, substitutions);
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = element<HTMLParagraphElement>('status');
const launchDesktop = element<HTMLButtonElement>('launch-desktop');
const feedback = element<HTMLParagraphElement>('feedback');
const pair = element<HTMLFormElement>('pair');
const logins = element<HTMLElement>('logins');
const accounts = element<HTMLUListElement>('accounts');
const generator = element<HTMLDetailsElement>('generator');
const pairCode = element<HTMLInputElement>('pair-code');
const autoFill = element<HTMLButtonElement>('auto-fill');
const autoFillSettings = element<HTMLElement>('auto-fill-settings');
const disableSiteAutoFill = element<HTMLButtonElement>('disable-site-auto-fill');
const generateForSite = element<HTMLButtonElement>('generate-for-site');
const savePrompts = element<HTMLButtonElement>('save-prompts');
const savePromptSettings = element('save-prompt-settings');
const siteSaveSettings = element('site-save-settings');
const toggleSiteSave = element<HTMLButtonElement>('toggle-site-save');
const enableHttpSave = element<HTMLButtonElement>('enable-http-save');
const savePanel = element('save-login');
const saveForm = element<HTMLFormElement>('save-form');
const saveEntryTitle = element<HTMLInputElement>('save-entry-title');
const saveUsername = element<HTMLInputElement>('save-username');
const saveGroup = element<HTMLSelectElement>('save-group');
let saveContext: {target: SiteTarget; session: string; draft?: LoginDraft} | undefined;
let busy = false;
let feedbackTimer: ReturnType<typeof setInterval> | undefined;

const retryErrors = new Set([
  'locked', 'unpaired', 'disabled', 'staleSession', 'entryUnavailable', 'desktopUnavailable',
  'pageChanged', 'groupUnavailable', 'draftUnavailable', 'draftVaultChanged', 'draftExists',
]);

async function send(request: PopupRequest): Promise<PopupReply> {
  try {
    return await chrome.runtime.sendMessage(request) as PopupReply ?? {error: 'internalError'};
  } catch {
    return {error: 'internalError'};
  }
}

function showFeedback(message: string, expiresAt?: number) {
  clearInterval(feedbackTimer);
  feedback.hidden = !message;
  feedback.textContent = message;
  if (expiresAt === undefined) return;
  const update = () => {
    const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    feedback.textContent = remaining > 0 ? text('totpCopied', String(remaining)) : text('totpExpired');
    if (remaining === 0) clearInterval(feedbackTimer);
  };
  feedbackTimer = setInterval(update, 250);
  update();
}

function errorText(error: string): string {
  return text(error) || text('internalError');
}

function showLoadError(error: string) {
  showSavePanel();
  logins.hidden = true;
  accounts.replaceChildren();
  generator.hidden = true;
  pair.hidden = error !== 'unpaired';
  status.textContent = errorText(error);
}

function showAutoFill(mode?: AutoFillMode) {
  autoFillSettings.hidden = mode === undefined;
  const enabled = mode === 'global';
  autoFill.textContent = text(enabled ? 'autoFillOn' : 'autoFillOff');
  autoFill.setAttribute('aria-pressed', String(enabled));
  autoFill.onclick = () => void run(() => setAutoFill(!enabled));
  disableSiteAutoFill.hidden = mode !== 'sites';
}

function showSavePrompts(enabled?: boolean, site?: SaveSite) {
  savePromptSettings.hidden = enabled === undefined;
  savePrompts.textContent = text(enabled ? 'autoFillOn' : 'autoFillOff');
  savePrompts.setAttribute('aria-pressed', String(enabled === true));
  savePrompts.onclick = () => void run(() => setSiteFeature('setSavePrompts', !enabled, site?.needsHttpPermission));
  siteSaveSettings.hidden = !site || (!enabled && !site.blocked);
  if (!site) return;
  toggleSiteSave.textContent = text(site.blocked ? 'resumeSiteSave' : 'neverSaveSite');
  toggleSiteSave.onclick = () => void run(async () => {
    const result = await send({action: 'setSiteSaveBlocked', origin: site.origin, blocked: !site.blocked});
    if ('error' in result) await showActionError(result.error);
    else await refresh();
  });
  enableHttpSave.hidden = !enabled || site.blocked || !site.needsHttpPermission;
  enableHttpSave.onclick = () => void run(() => setSiteFeature('setSavePrompts', true, true));
}

const setAutoFill = (enabled: boolean) => setSiteFeature('setAutoFill', enabled);

async function setSiteFeature(action: 'setAutoFill' | 'setSavePrompts', enabled: boolean, includeHttp = false) {
  const auto = action === 'setAutoFill';
  const intentKey = auto ? autoFillIntentKey : savePromptsIntentKey;
  if (enabled) {
    const remember = chrome.storage.session.set({[intentKey]: Date.now() + 5 * 60_000});
    const origins = includeHttp ? [globalAutoFillMatch, httpSavePromptsMatch] : [globalAutoFillMatch];
    const ask = chrome.permissions.request({origins});
    const [, granted] = await Promise.all([remember, ask]);
    if (!granted) {
      await chrome.storage.session.remove(intentKey);
      showFeedback(text(auto ? 'autoFillPermissionDenied' : 'savePromptsPermissionDenied'));
      return;
    }
  }
  const result = await send({action, enabled});
  if (enabled) await chrome.storage.session.remove(intentKey);
  if ('error' in result) await showActionError(result.error);
  else await refresh();
}

function showSavePanel(reply?: LoadResult) {
  const previous = saveContext?.draft;
  const draft = reply?.draft;
  saveContext = reply?.target && reply.session
    ? {target: reply.target, session: reply.session, draft} : undefined;
  generateForSite.hidden = !saveContext || !!draft || !!reply?.inlineSavePending;
  savePanel.hidden = !draft;
  if (!draft) {
    saveEntryTitle.value = '';
    saveUsername.value = '';
    saveGroup.replaceChildren();
    return;
  }
  const sameDraft = previous?.id === draft.id;
  if (!sameDraft && reply?.target) saveEntryTitle.value = new URL(reply.target.href).hostname;
  const edited = sameDraft && saveUsername.value !== previous.username;
  if (!edited) saveUsername.value = draft.username;
  const selectedGroup = sameDraft ? saveGroup.value : '';
  saveGroup.replaceChildren(new Option(text('chooseSaveGroup'), ''));
  for (const group of draft.groups ?? []) {
    saveGroup.add(new Option(group.label || text('unnamedGroup'), group.id));
  }
  if (draft.groups?.some((group) => group.id === selectedGroup)) saveGroup.value = selectedGroup;
  element('save-hint').textContent = text(draft.error ?? 'saveLoginHint');
  saveForm.hidden = !draft.groups?.length;
}

function showVault(reply: LoadResult) {
  pair.hidden = true;
  generator.hidden = false;
  logins.hidden = !reply.target;
  accounts.replaceChildren();
  showSavePanel(reply);
  if (reply.target) {
    element<HTMLHeadingElement>('site').textContent = new URL(reply.target.href).host;
  }
  if (reply.status === 'locked') {
    status.textContent = text('locked');
    return;
  }
  if (reply.siteError || !reply.target || !reply.session) {
    status.textContent = errorText(reply.siteError ?? 'unsupportedSite');
    return;
  }
  const {target, session} = reply;
  if (target.origin.startsWith('http://')) {
    status.textContent = text('httpSaveOnly');
    return;
  }
  const matches = reply.accounts ?? [];
  const needsChoice = reply.truncated || matches.length > 1;
  status.textContent = reply.truncated ? text('truncated') : needsChoice
    ? text('chooseAccount') : matches.length ? '' : text('noMatches');
  for (const account of matches) {
    const item = document.createElement('li');
    item.className = 'row';
    const label = document.createElement('div');
    label.className = 'account-label';
    const title = document.createElement('strong');
    title.textContent = account.title || account.username || text('untitledEntry');
    title.title = title.textContent;
    label.append(title);
    if (account.title && account.username) {
      const username = document.createElement('small');
      username.textContent = username.title = account.username;
      label.append(username);
    }
    item.append(label);
    if (account.hasTotp) {
      item.append(actionButton('copyTotp', () => copyTotp({action: 'totp', target, session, id: account.id})));
    }
    item.append(actionButton('fill', async () => {
      const result = await send({action: 'fill', target, session, id: account.id});
      if ('error' in result) await showActionError(result.error);
      else if ('ok' in result) showFeedback(text('filled'));
    }));
    accounts.append(item);
  }
}

function actionButton(key: string, action: () => Promise<void>) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text(key);
  button.addEventListener('click', () => void run(action));
  return button;
}

async function refresh() {
  showLoad(await send({action: 'load'}));
}

function showLoad(reply: PopupReply) {
  launchDesktop.hidden = !('error' in reply && reply.error === 'desktopUnavailable');
  showAutoFill(reply.autoFillMode);
  showSavePrompts(reply.savePrompts, reply.saveSite);
  if ('error' in reply) showLoadError(reply.error);
  else if ('status' in reply) showVault(reply);
}

async function startDesktop() {
  showFeedback(text('launchingDesktop'));
  const result = await send({action: 'launchDesktop'});
  if ('error' in result) {
    showFeedback(errorText(result.error));
    return;
  }

  const deadline = Date.now() + 8_000;
  do {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const reply = await send({action: 'load'});
    if (!('error' in reply) || reply.error !== 'desktopUnavailable') {
      showFeedback('');
      showLoad(reply);
      return;
    }
  } while (Date.now() < deadline);
  showFeedback(text('desktopLaunchPending'));
}

async function showActionError(error: string) {
  if (retryErrors.has(error)) await refresh();
  showFeedback(errorText(error));
}

async function copyTotp(request: PopupRequest) {
  const result = await send(request);
  if ('error' in result) {
    await showActionError(result.error);
  } else if ('code' in result) {
    if (result.expiresAt <= Date.now()) {
      showFeedback(text('totpExpired'));
      return;
    }
    await navigator.clipboard.writeText(result.code);
    showFeedback(text('copied'), result.expiresAt);
  }
}

async function run(action: () => Promise<void>) {
  if (busy) return;
  busy = true;
  showFeedback('');
  const buttons = Array.from(document.querySelectorAll('button'));
  buttons.forEach((button) => button.disabled = true);
  try {
    await action();
  } catch {
    showFeedback(text('actionFailed'));
  } finally {
    busy = false;
    buttons.forEach((button) => button.disabled = false);
  }
}

document.documentElement.lang = chrome.i18n.getUILanguage();
document.title = text('extensionName');
for (const node of document.querySelectorAll<HTMLElement>('[data-message]')) {
  node.textContent = text(node.dataset.message!);
}
element('refresh').addEventListener('click', () => void run(refresh));
launchDesktop.addEventListener('click', () => void run(startDesktop));
disableSiteAutoFill.addEventListener('click', () => void run(() => setAutoFill(false)));
pair.addEventListener('submit', (event) => {
  event.preventDefault();
  void run(async () => {
    const code = pairCode.value.trim();
    pairCode.value = '';
    const reply = await send({action: 'pair', code});
    if ('error' in reply) await showActionError(reply.error);
    else if ('ok' in reply) await refresh();
  });
});
saveForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void run(async () => {
    if (!saveContext?.draft) return;
    const {target, session, draft} = saveContext;
    const title = saveEntryTitle.value.trim();
    if (!title) {
      showFeedback(text('saveTitleRequired'));
      return;
    }
    const username = saveUsername.value;
    if (!username.trim()) {
      showFeedback(text('saveUsernameRequired'));
      return;
    }
    const reply = await send({
      action: 'saveLogin', target, session, draftId: draft.id, title, username, groupId: saveGroup.value,
    });
    if ('error' in reply) await showActionError(reply.error);
    else if ('ok' in reply) {
      await refresh();
      showFeedback(text('loginSaved'));
    }
  });
});
element('discard-login').addEventListener('click', () => void run(async () => {
  if (!saveContext?.draft) return;
  const {target, draft} = saveContext;
  const reply = await send({action: 'discardLogin', target, draftId: draft.id});
  if ('error' in reply) await showActionError(reply.error);
  else if ('ok' in reply) await refresh();
}));
element<HTMLFormElement>('generate').addEventListener('submit', (event) => {
  event.preventDefault();
  void run(async () => {
    const options = {
      length: element<HTMLInputElement>('length').valueAsNumber,
      uppercase: element<HTMLInputElement>('uppercase').checked,
      lowercase: element<HTMLInputElement>('lowercase').checked,
      digits: element<HTMLInputElement>('digits').checked,
      symbols: element<HTMLInputElement>('symbols').checked,
    };
    const forSite = event.submitter === generateForSite && saveContext;
    const reply = forSite
      ? await send({action: 'generateForSite', options, target: forSite.target, session: forSite.session})
      : await send({action: 'generate', options});
    if ('error' in reply) await showActionError(reply.error);
    else if ('password' in reply) {
      await navigator.clipboard.writeText(reply.password);
      if (forSite) await refresh();
      showFeedback(text(forSite ? 'generatedForSite' : 'copied'));
    }
  });
});
status.textContent = text('connecting');
void run(refresh);
