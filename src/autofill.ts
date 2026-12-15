// Chromium loads this as a classic content script. Keep its state isolated
// per document, even when registrations for two ports match the same host.
(() => {
  type Offer = import('./protocol.js').AccountOffer;
  type Fields = import('./protocol.js').LoginFields;
  type Picker = import('./protocol.js').InlineAccountPicker;
  const context = globalThis as typeof globalThis & {keestoneAccountPicker?: Picker};
  if (context.keestoneAccountPicker) return;

  let deferred = new WeakMap<HTMLInputElement, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let reschedule = false;
  let nextAttempt = 0;
  let choosing = false;
  let current: {href: string; fields: Fields; offer: Offer} | undefined;
  let expiration: ReturnType<typeof setTimeout> | undefined;
  let anchor: HTMLInputElement | undefined;
  let menu: ReturnType<typeof buildMenu> | undefined;

  const text = (key: string) => chrome.i18n.getMessage(key);

  function buildMenu() {
    const host = document.createElement('div');
    for (const [property, value] of Object.entries({
      all: 'initial', position: 'fixed', display: 'block', 'z-index': '2147483647',
    })) {
      host.style.setProperty(property, value, 'important');
    }
    const root = host.attachShadow({mode: 'closed'});
    const style = new CSSStyleSheet();
    style.replaceSync(`
      :host {
        color-scheme: light dark;
        --text: #17251f; --panel: #fff; --border: #c8d7cf;
        --muted: #426155; --highlight: #def3e9; --accent: #066c50;
      }
      section, .launcher {
        box-sizing: border-box;
        color: var(--text); background: var(--panel);
        border: 1px solid var(--border); border-radius: 9px;
        box-shadow: 0 5px 20px #0004;
        font: 14px/1.4 system-ui, sans-serif;
      }
      section { overflow: auto; overscroll-behavior: contain; }
      [hidden] { display: none !important; }
      @media (prefers-color-scheme: dark) {
        :host {
          --text: #ebf4ee; --panel: #1d2723; --border: #496052;
          --muted: #b2c8bd; --highlight: #28493b; --accent: #88e6bf;
        }
      }
      header, footer { padding: 7px 12px; color: var(--muted); font-size: 12px; }
      section button {
        display: block; box-sizing: border-box; width: 100%; text-align: start;
        padding: 7px 12px; border: 0; background: transparent;
        color: inherit; cursor: pointer; font: inherit;
      }
      .launcher {
        position: fixed; height: 28px; padding: 0 9px;
        white-space: nowrap; cursor: pointer; color: var(--accent);
      }
      button:hover, button:focus {
        background: var(--highlight); outline: 2px solid var(--accent);
        outline-offset: -2px;
      }
      strong, small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      small { opacity: .85; }
    `);
    root.adoptedStyleSheets = [style];
    const panel = document.createElement('section');
    panel.id = 'keestone-choices';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', text('inlineChooseAccount'));
    const launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'launcher';
    launcher.textContent = text('extensionName');
    launcher.setAttribute('aria-label', text('inlineChooseAccount'));
    launcher.setAttribute('aria-controls', panel.id);
    launcher.addEventListener('click', (event) => {
      if (!event.isTrusted || !anchor) return;
      event.stopPropagation();
      // Moving focus out of the input dismisses the browser's own suggestions.
      launcher.focus({preventScroll: true});
      showMenu(anchor);
      if (!panel.hidden) panel.querySelector('button')?.focus({preventScroll: true});
    });
    root.append(launcher, panel);
    root.addEventListener('pointerdown', (event) => {
      // Keep the login field focused while selecting with a mouse or touch.
      if (event instanceof PointerEvent && event.pointerType === 'mouse' &&
          event.target instanceof Element && panel.contains(event.target) && event.target.closest('button')) {
        event.preventDefault();
      }
    });
    root.addEventListener('keydown', (event) => {
      if (!(event instanceof KeyboardEvent) || !event.isTrusted || !anchor) return;
      const buttons = Array.from(panel.querySelectorAll('button'));
      const index = buttons.findIndex((button) => button === root.activeElement);
      switch (event.key) {
        case 'Escape':
          anchor.focus({preventScroll: true});
          hideMenu();
          break;
        case 'ArrowDown':
          buttons[(index + 1) % buttons.length]?.focus();
          break;
        case 'ArrowUp':
          buttons[index <= 0 ? buttons.length - 1 : index - 1]?.focus();
          break;
        case 'Home':
          buttons[0]?.focus();
          break;
        case 'End':
          buttons.at(-1)?.focus();
          break;
        case 'Tab':
          anchor.focus({preventScroll: true});
          hideMenu();
          return;
        case 'Enter':
        case ' ': {
          const account = current?.offer.accounts[index];
          if (!account) return;
          void chooseAccount(account.id);
          break;
        }
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
    });
    return {host, panel, launcher};
  }

  function isValid(href: string, fields: Fields, offer: Offer) {
    return href === location.href && offer.expiresAt > Date.now() &&
      fields.password.isConnected &&
      (!fields.username || fields.username.isConnected);
  }

  function isLoginField(element: EventTarget | null): element is HTMLInputElement {
    return !!current && !!element && (element === current.fields.username || element === current.fields.password);
  }

  function hideMenu() {
    if (!menu) return;
    menu.panel.hidden = true;
    menu.launcher.setAttribute('aria-expanded', 'false');
  }

  function detachMenu() {
    menu?.host.remove();
    anchor = undefined;
  }

  function clearOffer() {
    clearTimeout(expiration);
    detachMenu();
    menu = undefined;
    current = undefined;
  }

  function positionMenu() {
    if (!anchor || !menu?.host.isConnected) return;
    const bounds = anchor.getBoundingClientRect();
    const margin = 8;
    const gap = 4;
    const width = Math.min(Math.max(bounds.width, 240), 360, innerWidth - margin * 2);
    if (width <= 0 || bounds.width <= 0 || bounds.bottom <= 0 || bounds.top >= innerHeight ||
        bounds.right <= 0 || bounds.left >= innerWidth) {
      detachMenu();
      return;
    }
    const launcherTop = Math.max(margin, bounds.top - gap - menu.launcher.offsetHeight);
    const below = innerHeight - bounds.bottom - gap - margin;
    const above = launcherTop - gap - margin;
    const preferredHeight = Math.min(menu.panel.scrollHeight, 150);
    const placeAbove = above > 0 && (above >= preferredHeight || above > below);
    const left = Math.min(Math.max(bounds.left, margin), innerWidth - width - margin);
    const style = menu.host.style;
    style.setProperty('width', `${width}px`, 'important');
    style.setProperty('left', `${left}px`, 'important');
    style.setProperty('top', placeAbove ? 'auto' : `${bounds.bottom + gap}px`, 'important');
    style.setProperty('bottom', placeAbove ? `${innerHeight - launcherTop + gap}px` : 'auto', 'important');
    menu.launcher.style.top = `${launcherTop}px`;
    menu.launcher.style.right = `${Math.max(margin, innerWidth - bounds.right)}px`;
    menu.panel.style.maxHeight = `${Math.max(0, Math.min(260, placeAbove ? above : below))}px`;
  }

  function showMenu(field: HTMLInputElement, open = true) {
    if (!current || choosing || !isValid(current.href, current.fields, current.offer) ||
        document.visibilityState !== 'visible') return;
    if (!menu) {
      menu = buildMenu();
      const header = document.createElement('header');
      header.textContent = text('inlineChooseAccount');
      menu.panel.append(header);
      for (const account of current.offer.accounts) {
        const button = document.createElement('button');
        button.type = 'button';
        button.tabIndex = -1;
        const title = document.createElement('strong');
        title.dir = 'auto';
        title.textContent = account.title || account.username || text('untitledEntry');
        button.append(title);
        if (account.title && account.username && account.title !== account.username) {
          const username = document.createElement('small');
          username.dir = 'auto';
          username.textContent = account.username;
          button.append(username);
        }
        button.addEventListener('click', (event) => {
          if (!event.isTrusted) return;
          event.stopPropagation();
          void chooseAccount(account.id);
        });
        menu.panel.append(button);
      }
      if (current.offer.truncated) {
        const footer = document.createElement('footer');
        footer.textContent = text('truncated');
        menu.panel.append(footer);
      }
    }
    anchor = field;
    menu.panel.hidden = !open;
    menu.launcher.setAttribute('aria-expanded', String(open));
    if (!menu.host.isConnected) {
      const parent = field.closest('dialog[open]') ?? document.documentElement;
      parent.append(menu.host);
    }
    positionMenu();
  }

  async function chooseAccount(accountId: string) {
    if (!current || choosing) return;
    const {href, fields, offer} = current;
    const field = anchor;
    choosing = true;
    field?.focus({preventScroll: true});
    hideMenu();
    try {
      await chrome.runtime.sendMessage({action: 'selectAccount', href, offerId: offer.id, accountId});
    } catch {
      // The extension can be reloaded while this tab is open.
    } finally {
      choosing = false;
      // Wait for another field interaction before offering to replace this login again.
      deferred.set(fields.password, href);
      clearOffer();
    }
  }

  context.keestoneAccountPicker = {
    offer(href, fields, offer) {
      clearOffer();
      current = {href, fields, offer};
      expiration = setTimeout(clearOffer, Math.max(0, offer.expiresAt - Date.now()));
      const field = document.activeElement;
      if (isLoginField(field)) showMenu(field);
      else showMenu(fields.username ?? fields.password, false);
    },
    matches(href, fields, offerId) {
      return !!current && current.offer.id === offerId &&
        current.fields.password === fields.password && current.fields.username === fields.username &&
        isValid(href, fields, current.offer);
    },
  };

  async function attempt() {
    timer = undefined;
    if (document.visibilityState !== 'visible' || choosing) return;
    if (current) {
      if (isValid(current.href, current.fields, current.offer)) {
        positionMenu();
        return;
      }
      clearOffer();
    }
    nextAttempt = Date.now() + 1500;
    const href = location.href;
    const password = Array.from(document.querySelectorAll<HTMLInputElement>('input[type=password]')).find(
      (input) => input.getClientRects().length > 0 && !input.disabled && !input.readOnly &&
        deferred.get(input) !== href,
    );
    if (!password) return;
    busy = true;
    try {
      const result = await chrome.runtime.sendMessage({action: 'autoFill', href});
      if (result?.waitForFocus) deferred.set(password, href);
    } catch {
      // A tab can outlive the extension context after an update.
    } finally {
      busy = false;
      if (reschedule) {
        reschedule = false;
        schedule();
      }
    }
  }

  function onFocus() {
    if (document.visibilityState !== 'visible') return;
    deferred = new WeakMap();
    nextAttempt = 0;
    schedule();
  }

  function onLoginInteraction(event: FocusEvent | PointerEvent) {
    if (!event.isTrusted || event.target === menu?.host) return;
    if (isLoginField(event.target)) {
      showMenu(event.target);
      return;
    }
    hideMenu();
    if (event.target instanceof HTMLInputElement) onFocus();
  }

  function schedule() {
    if (document.visibilityState !== 'visible') return;
    if (busy) {
      reschedule = true;
      return;
    }
    if (timer !== undefined) return;
    timer = setTimeout(() => void attempt(), Math.max(150, nextAttempt - Date.now()));
  }

  new MutationObserver(schedule).observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'type', 'disabled', 'readonly'],
  });
  document.addEventListener('visibilitychange', onFocus);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') detachMenu();
    else if (current) {
      const field = document.activeElement;
      if (isLoginField(field)) showMenu(field);
      else showMenu(current.fields.username ?? current.fields.password, false);
    }
  });
  document.addEventListener('focusin', onLoginInteraction, true);
  document.addEventListener('pointerdown', onLoginInteraction, true);
  document.addEventListener('keydown', (event) => {
    if (!event.isTrusted || !isLoginField(event.target)) return;
    if (event.key === 'Escape' && menu?.host.isConnected && !menu.panel.hidden) {
      hideMenu();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      showMenu(event.target);
      if (!menu?.host.isConnected || menu.panel.hidden) return;
      const buttons = menu.panel.querySelectorAll('button');
      buttons[event.key === 'ArrowDown' ? 0 : buttons.length - 1]?.focus();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }, true);
  window.addEventListener('pageshow', schedule);
  window.addEventListener('hashchange', schedule);
  window.addEventListener('popstate', schedule);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', hideMenu);
  window.addEventListener('resize', positionMenu);
  window.addEventListener('scroll', positionMenu, true);
  schedule();
})();
