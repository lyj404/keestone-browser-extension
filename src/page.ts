import type {AccountOffer, InlineAccountPicker} from './protocol.js';

export type LoginCredentials = {username: string; password: string};
export type FillAction = 'manual' | 'probe' |
  {offer: AccountOffer} | {selection: string};
export type FillResult = {ok: true} | {error: string};

// Chromium serializes this function for execution in the isolated world. Keep
// its helpers inside the function so it can run without access to this module.
export function fillLogin(
  expectedHref: string,
  credentials?: LoginCredentials | null,
  action: FillAction = 'manual',
): FillResult {
  if (window.top !== window || location.href !== expectedHref || location.protocol !== 'https:') {
    return {error: 'pageChanged'};
  }

  const visible = (element: HTMLElement) => {
    const style = getComputedStyle(element);
    return element.getClientRects().length > 0 && style.visibility === 'visible' &&
      !element.matches(':disabled, [readonly]') &&
      !element.closest('[inert], [hidden], [aria-hidden="true"]');
  };
  const autocomplete = (input: HTMLInputElement) => (input.autocomplete || '').toLowerCase().split(/\s+/);
  const sameOriginAction = (action: string | null) => {
    try {
      const url = new URL(action || location.href, document.baseURI);
      return url.origin === location.origin && !url.username && !url.password;
    } catch {
      return false;
    }
  };
  const submitMode = (form: HTMLFormElement, password: HTMLInputElement, username?: HTMLInputElement) => {
    if (!sameOriginAction(form.getAttribute('action'))) return null;
    const post = form.method === 'post';
    // Angular's form directive handles the submit event. Unnamed controls
    // also keep these credentials out of a native GET form submission.
    const angular = !post && !form.hasAttribute('method') && !form.hasAttribute('action') &&
      form.noValidate && form.matches('.ng-pristine, .ng-dirty') &&
      password.hasAttribute('formcontrolname') && !password.name &&
      (!username || (username.hasAttribute('formcontrolname') && !username.name));
    if (!post && !angular) return null;
    // Form controls can be associated using a form attribute, including
    // submit controls that live outside the form subtree.
    const submitters = Array.from(document.querySelectorAll('button, input')).filter(
      (element): element is HTMLButtonElement | HTMLInputElement =>
        (element instanceof HTMLButtonElement || element instanceof HTMLInputElement) &&
        element.form === form && (element.type === 'submit' || element.type === 'image'),
    );
    const safeSubmitters = submitters.every(
      (button) => post
        ? (!button.hasAttribute('formaction') || sameOriginAction(button.getAttribute('formaction'))) &&
          (!button.hasAttribute('formmethod') || button.formMethod.toLowerCase() === 'post')
        : !button.hasAttribute('formaction') && !button.hasAttribute('formmethod'),
    );
    return safeSubmitters ? (post ? 'post' : 'script') : null;
  };

  const inputs = Array.from(document.querySelectorAll('input'));
  const passwords = inputs.filter((input) => input.type === 'password' && visible(input));
  if (passwords.length !== 1 || autocomplete(passwords[0]).includes('new-password')) {
    return {error: 'ambiguousForm'};
  }
  const [password] = passwords;
  const form = password.form;
  const usernameCandidates = (scope: HTMLElement) => {
    const text = inputs.filter((input) => input.form === form && scope.contains(input) &&
      ['text', 'email', 'tel'].includes(input.type) && visible(input) &&
      !autocomplete(input).some((value) => ['one-time-code', 'new-password', 'cc-number'].includes(value)),
    );
    const marked = text.filter((input) => autocomplete(input).includes('username'));
    if (marked.length > 0) return marked;
    const preceding = text.filter((input) =>
      Boolean(input.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING),
    );
    const identified = preceding.filter((input) => {
      if (input.type === 'email' || input.type === 'tel') return true;
      const labelText = Array.from(input.labels ?? [], (label) => label.textContent).join(' ');
      const hints = [input.name, input.id, input.placeholder, input.getAttribute('aria-label'), labelText].join(' ');
      return /(?:^|[^a-z])(?:user(?:name)?|e-?mail|account|phone|login)(?:[^a-z]|$)|用户名|邮箱|电子邮件|手机号|账号|账户/i.test(hints);
    });
    return identified.length > 0 ? identified : preceding;
  };

  const standaloneUsernames = () => {
    for (let group = password.parentElement; group && group !== document.body; group = group.parentElement) {
      const usernames = usernameCandidates(group);
      if (usernames.length === 0) continue;
      // JavaScript login panels can use inputs with no HTML form. Require a
      // local sign-in control before treating the group as a login.
      const loginAction = Array.from(group.querySelectorAll<HTMLElement>('button, input[type=button], [role=button]'))
        .some((button) => {
          if (!visible(button) || button.closest('form') ||
              ((button instanceof HTMLButtonElement || button instanceof HTMLInputElement) && button.form)) {
            return false;
          }
          const label = button.getAttribute('aria-label') ??
            (button instanceof HTMLInputElement ? button.value : button.textContent ?? '');
          return /^(?:log\s*in|sign\s*in|登录|登陆|登入|登錄)$/i.test(label.trim());
        });
      if (loginAction) return usernames;
    }
    return [];
  };

  // Form-associated inputs can be located outside the form element.
  const usernames = form ? usernameCandidates(document.documentElement) : standaloneUsernames();
  if (usernames.length > 1 || (!form && usernames.length !== 1)) {
    return {error: 'ambiguousForm'};
  }
  const [username] = usernames;
  const mode = form ? submitMode(form, password, username) : null;
  if (form && !mode) return {error: 'unsafeForm'};
  if (action !== 'manual' && document.visibilityState !== 'visible') {
    return {error: 'autoFillSkipped'};
  }
  if (typeof action === 'object') {
    const picker = (globalThis as typeof globalThis & {keestoneAccountPicker?: InlineAccountPicker})
      .keestoneAccountPicker;
    const fields = {password, username};
    if ('offer' in action) {
      if (!picker) return {error: 'autoFillSkipped'};
      picker.offer(expectedHref, fields, action.offer);
      return {ok: true};
    }
    if (!picker?.matches(expectedHref, fields, action.selection)) return {error: 'pageChanged'};
  }
  if (!credentials) return {ok: true};

  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setValue) return {error: 'ambiguousForm'};
  if (form && mode === 'script') {
    // Let framework handlers receive the event while keeping native
    // navigation disabled, even if the framework's handler is absent.
    const context = globalThis as typeof globalThis & {keestoneGuardedForms?: WeakSet<HTMLFormElement>};
    const guarded = context.keestoneGuardedForms ??= new WeakSet();
    if (!guarded.has(form)) {
      form.addEventListener('submit', (event) => event.preventDefault(), true);
      guarded.add(form);
    }
  }
  const fields: [HTMLInputElement, string][] = [[password, credentials.password]];
  if (username && credentials.username) fields.unshift([username, credentials.username]);
  for (const [input, value] of fields) setValue.call(input, value);
  for (const [input] of fields) {
    input.dispatchEvent(new Event('input', {bubbles: true, composed: true}));
    input.dispatchEvent(new Event('change', {bubbles: true}));
  }
  return {ok: true};
}
