// A classic script registered only after the user enables saving prompts.
(() => {
  const context = globalThis as typeof globalThis & {keestoneSavePromptsStarted?: boolean};
  if (context.keestoneSavePromptsStarted || window.top !== window ||
      (location.protocol !== 'https:' && location.protocol !== 'http:')) return;
  context.keestoneSavePromptsStarted = true;

  type Pending = {id: string; expiresAt: number};
  type PageSavePrompt = import('./protocol.js').PageSavePrompt;
  type PageSaveGroups = import('./protocol.js').PageSaveGroups;
  type Failure = import('./protocol.js').Failure;
  let pending: Pending | undefined;
  let enabled = true;
  let checking = false;
  let recheck = false;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let confirmTimer: ReturnType<typeof setTimeout> | undefined;
  let observer: MutationObserver | undefined;
  let closePrompt: (() => void) | undefined;

  const visible = (element: HTMLElement) => element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible' &&
    !element.closest('[hidden], [inert], [aria-hidden="true"]');
  const label = (element: HTMLElement) => (element.getAttribute('aria-label') ||
    element.getAttribute('title') || (element instanceof HTMLInputElement ? element.value : element.textContent) ||
    '').trim();
  const signIn = /^(?:sign\s*in|log\s*in|登录|登陆|登入|登錄|anmelden|iniciar sesi[oó]n|connexion|ログイン|로그인)$/i;
  const signOut = /^(?:sign\s*out|log\s*out|退出登录|退出登入|注销|登出|登出帳戶|abmelden|cerrar sesi[oó]n|d[ée]connexion|ログアウト|로그아웃)$/i;
  const account = /^(?:account menu|profile menu|user menu|your profile|my profile|个人中心|个人资料|账号菜单|使用者選單)$/i;
  const secondFactor = /(?:^|\/)(?:mfa|2fa|otp|verify|verification|challenge|checkpoint|captcha|reset-password|forgot-password)(?:\/|$)/i;

  function hasSignedInUi() {
    if (document.querySelector('tb-home, [data-authenticated="true"]')) return true;
    // A redirect or an absent password field is not evidence on its own.
    return Array.from(document.querySelectorAll<HTMLElement>(
      'a[href], button, [role=button], [role=menuitem], input[type=submit], [role=status], h1, h2',
    )).some((element) => {
      if (!visible(element)) return false;
      const text = label(element);
      if (signOut.test(text) || account.test(text) ||
          /^(?:you (?:are|have been) signed in|signed in successfully|登录成功|登入成功)[.!。！]?$/i.test(text)) return true;
      if (!(element instanceof HTMLAnchorElement) || !element.hasAttribute('href')) return false;
      return /\/(?:logout|signout|sign-out)\/?$/i.test(element.pathname);
    });
  }

  function loginFields(scope: HTMLElement) {
    const inputs = scope instanceof HTMLFormElement
      ? Array.from(scope.elements).filter((element): element is HTMLInputElement => element instanceof HTMLInputElement)
      : Array.from(scope.querySelectorAll<HTMLInputElement>('input')).filter((input) => !input.form);
    const tokens = (input: HTMLInputElement) => input.autocomplete.toLowerCase().split(/\s+/);
    const passwords = inputs.filter((input) => visible(input) &&
      (input.type === 'password' || tokens(input).includes('current-password')));
    if (passwords.length !== 1 || tokens(passwords[0]).includes('new-password')) return;
    const [password] = passwords;
    const marked = inputs.filter((input) => input !== password && !input.disabled &&
      ['text', 'email', 'tel', 'hidden'].includes(input.type) && tokens(input).includes('username'));
    const candidates = inputs.filter((input) => ['text', 'email', 'tel'].includes(input.type) &&
      !input.disabled && visible(input) && !tokens(input).includes('one-time-code') &&
      Boolean(input.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING));
    const identified = candidates.filter((input) => input.type === 'email' || input.type === 'tel' ||
      /username|email|login|account|user|phone|账号|用户名|邮箱/i.test([input.name, input.id, input.placeholder].join(' ')));
    const usernames = marked.length ? marked : identified.length ? identified : candidates;
    if (usernames.length !== 1 || !usernames[0].value.trim() || usernames[0].value.length > 256 ||
        password.disabled || !password.value || password.value.length > 1024) return;
    return {username: usernames[0].value, password: password.value};
  }

  function stopWatching() {
    clearTimeout(expiryTimer);
    clearTimeout(confirmTimer);
    confirmTimer = undefined;
    observer?.disconnect();
    observer = undefined;
    pending = undefined;
  }

  function showPrompt({id, expiresAt, title, username}: PageSavePrompt) {
    closePrompt?.();
    const text = (key: string) => chrome.i18n.getMessage(key);
    const host = document.createElement('div');
    const root = host.attachShadow({mode: 'closed'});
    const style = new CSSStyleSheet();
    style.replaceSync(`
      :host { all: initial; }
      dialog {
        color-scheme: light dark; box-sizing: border-box;
        --surface: #f5faf7; --border: #b7ccc1; --field: #fff; --text: #173127;
        --accent: #126449; --on-accent: #fff; --muted: #4a6056;
        width: min(420px, calc(100vw - 32px)); padding: 20px; margin: auto;
        border: 1px solid var(--border); border-radius: 12px;
        background: var(--surface); color: var(--text); box-shadow: 0 14px 48px #0005;
        font: 14px/1.45 system-ui, sans-serif;
      }
      @media (prefers-color-scheme: dark) {
        dialog {
          --surface: #172923; --border: #4b6e60; --field: #213831; --text: #f1f8f4;
          --accent: #8be1bc; --on-accent: #102e22; --muted: #b7cfc2;
        }
      }
      dialog::backdrop { background: #09151070; }
      h2 { font-size: 17px; margin: 0 0 16px; }
      form, label { display: grid; }
      form { gap: 12px; }
      label { gap: 5px; }
      input, select, button {
        min-width: 0; padding: 7px 10px; border: 1px solid var(--border); border-radius: 7px;
        background: var(--field); color: inherit; font: inherit;
      }
      button { cursor: pointer; }
      button[type=submit] { background: var(--accent); color: var(--on-accent); border-color: transparent; }
      button:disabled { opacity: .6; cursor: default; }
      :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
      p { margin: 0; color: var(--muted); }
      p:empty { display: none; }
      footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
    `);
    root.adoptedStyleSheets = [style];
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-labelledby', 'keestone-save-heading');
    const heading = document.createElement('h2');
    heading.id = 'keestone-save-heading';
    heading.textContent = text('saveAfterLoginPrompt');
    const form = document.createElement('form');
    const entryTitle = document.createElement('input');
    entryTitle.required = true;
    entryTitle.maxLength = 256;
    entryTitle.autocomplete = 'off';
    entryTitle.value = title;
    const entryUsername = document.createElement('input');
    entryUsername.required = true;
    entryUsername.maxLength = 256;
    entryUsername.autocomplete = 'off';
    entryUsername.spellcheck = false;
    entryUsername.value = username;
    const group = document.createElement('select');
    group.required = true;
    group.disabled = true;
    const field = (message: string, control: HTMLInputElement | HTMLSelectElement) => {
      const label = document.createElement('label');
      label.append(text(message), control);
      return label;
    };
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = text('saveLogin');
    save.disabled = true;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = text('refresh');
    retry.hidden = true;
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.textContent = text('saveAfterLoginDismiss');
    const never = document.createElement('button');
    never.type = 'button';
    never.textContent = text('neverSaveSite');
    const footer = document.createElement('footer');
    footer.append(retry, never, dismiss, save);
    form.append(field('saveEntryTitle', entryTitle), field('saveUsername', entryUsername),
      field('saveGroup', group), status, footer);
    dialog.append(heading, form);
    root.append(dialog);
    document.documentElement.append(host);
    dialog.showModal();

    function remove() {
      clearTimeout(expiry);
      if (closePrompt === remove) closePrompt = undefined;
      dialog.close();
      host.remove();
    }
    const expiry = setTimeout(remove, Math.max(0, expiresAt - Date.now()));
    closePrompt = remove;
    const showError = (error: string) => {
      status.textContent = text(error) || text('internalError');
      retry.hidden = false;
    };
    let session: string | undefined;
    async function loadGroups() {
      const selected = group.value;
      status.textContent = text('loadingSaveGroups');
      group.disabled = true;
      save.disabled = true;
      retry.hidden = true;
      session = undefined;
      try {
        const result = await chrome.runtime.sendMessage({action: 'pageSaveGroups', id}) as PageSaveGroups | Failure | undefined;
        if (!result || 'error' in result) {
          showError(result?.error ?? 'internalError');
          return;
        }
        group.replaceChildren(new Option(text('chooseSaveGroup'), ''));
        for (const {id, label} of result.groups) group.add(new Option(label || text('unnamedGroup'), id));
        if (!result.groups.length) {
          showError('groupUnavailable');
          return;
        }
        if (result.groups.some(({id}) => id === selected)) group.value = selected;
        session = result.session;
        group.disabled = false;
        save.disabled = false;
        status.textContent = '';
      } catch {
        showError('internalError');
      }
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!event.isTrusted || !session || save.disabled) return;
      const title = entryTitle.value.trim();
      const username = entryUsername.value;
      if (!title || !username.trim()) {
        status.textContent = text(title ? 'saveUsernameRequired' : 'saveTitleRequired');
        return;
      }
      save.disabled = true;
      dismiss.disabled = true;
      never.disabled = true;
      retry.hidden = true;
      try {
        const result = await chrome.runtime.sendMessage({
          action: 'savePageLogin', id, session, groupId: group.value, title, username,
        });
        if (result?.ok) {
          status.textContent = text('loginSaved');
          entryTitle.disabled = true;
          entryUsername.disabled = true;
          group.disabled = true;
          setTimeout(remove, 900);
          return;
        }
        showError(result?.error ?? 'internalError');
      } catch {
        showError('internalError');
      }
      save.disabled = false;
      dismiss.disabled = false;
      never.disabled = false;
    });
    function discard(event: Event) {
      event.preventDefault();
      if (!event.isTrusted || dismiss.disabled) return;
      void chrome.runtime.sendMessage({action: 'dismissLoginSave', id}).catch(() => {});
      remove();
    }
    dismiss.addEventListener('click', discard);
    never.addEventListener('click', async (event) => {
      if (!event.isTrusted || never.disabled) return;
      never.disabled = true;
      save.disabled = true;
      const result = await chrome.runtime.sendMessage({action: 'neverSavePageLogin', id}).catch(() => undefined);
      if (result?.ok) remove();
      else {
        never.disabled = false;
        save.disabled = !session;
        showError(result?.error ?? 'internalError');
      }
    });
    dialog.addEventListener('cancel', discard);
    retry.addEventListener('click', (event) => {
      if (event.isTrusted) void loadGroups();
    });
    void loadGroups();
  }

  function isSignedIn() {
    return !secondFactor.test(location.pathname) &&
      !Array.from(document.querySelectorAll<HTMLInputElement>(
        'input[type=password], input[autocomplete~=current-password], input[autocomplete=one-time-code], input[name=otp], input[name=verification_code]',
      ))
        .some(visible) && hasSignedInUi();
  }

  function checkOutcome() {
    if (!pending) return;
    if (pending.expiresAt <= Date.now()) {
      stopWatching();
      return;
    }
    if (!isSignedIn()) {
      clearTimeout(confirmTimer);
      confirmTimer = undefined;
      return;
    }
    if (confirmTimer !== undefined) return;
    confirmTimer = setTimeout(async () => {
      confirmTimer = undefined;
      if (!pending || !isSignedIn()) {
        checkOutcome();
        return;
      }
      const {id} = pending;
      stopWatching();
      try {
        const result = await chrome.runtime.sendMessage({action: 'confirmedPageLogin', id});
        if (enabled && result?.ok && result.prompt?.expiresAt > Date.now()) showPrompt(result.prompt);
      } catch {
        // An extension reload clears the pending attempt.
      }
    }, 400);
  }

  async function watchOutcome() {
    if (!enabled) return;
    if (checking) {
      recheck = true;
      return;
    }
    checking = true;
    try {
      const attempt = await chrome.runtime.sendMessage({action: 'pendingPageLogin'}) as Pending | undefined;
      if (!enabled || !attempt || attempt.expiresAt <= Date.now()) return;
      pending = attempt;
      clearTimeout(expiryTimer);
      expiryTimer = setTimeout(stopWatching, attempt.expiresAt - Date.now());
      if (!observer) {
        observer = new MutationObserver(checkOutcome);
        observer.observe(document.documentElement, {
          subtree: true, childList: true, attributes: true, characterData: true,
          attributeFilter: ['class', 'hidden', 'aria-hidden', 'aria-label', 'href', 'style', 'type', 'data-authenticated'],
        });
      }
      checkOutcome();
    } catch {
      // The extension may have been reloaded.
    } finally {
      checking = false;
      if (recheck) {
        recheck = false;
        void watchOutcome();
      }
    }
  }

  function submitted(scope: HTMLElement) {
    if (!enabled || secondFactor.test(location.pathname) || hasSignedInUi()) return;
    const login = loginFields(scope);
    if (!login) return;
    void chrome.runtime.sendMessage({action: 'pageLoginSubmitted', ...login})
      .then(() => watchOutcome()).catch(() => {});
  }

  window.addEventListener('submit', (event) => {
    if (event.isTrusted && event.target instanceof HTMLFormElement) submitted(event.target);
  }, true);
  window.addEventListener('click', (event) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLElement>('button, input[type=button], [role=button]');
    if (!button || !signIn.test(label(button))) return;
    const form = button.closest('form');
    if (form && button instanceof HTMLButtonElement && button.type === 'submit') return;
    if (form) {
      submitted(form);
      return;
    }
    for (let scope = button.parentElement; scope && scope !== document.body; scope = scope.parentElement) {
      if (scope.querySelector('input[type=password], input[autocomplete~=current-password]')) {
        submitted(scope);
        break;
      }
    }
  }, true);
  chrome.runtime.onMessage.addListener((request, sender) => {
    if (sender.id !== chrome.runtime.id) return;
    if (request?.action === 'watchPageLogin') {
      enabled = true;
      void watchOutcome();
    }
    if (request?.action === 'stopPageLoginWatch') {
      const {scope} = request;
      if (scope && (scope === 'http://' ? location.protocol !== 'http:' : new URL(scope).origin !== location.origin)) return;
      enabled = false;
      stopWatching();
      closePrompt?.();
    }
  });
  window.addEventListener('popstate', checkOutcome);
  window.addEventListener('hashchange', checkOutcome);
  void watchOutcome();
})();
