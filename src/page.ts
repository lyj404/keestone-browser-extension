// Chromium serializes this function for execution in the isolated world. Keep
// its helpers inside the function so it can run without access to this module.
export function fillLogin(
  expectedHref: string,
  credentials?: {username: string; password: string} | null,
  automatic = false,
): {ok: true} | {error: string} {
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
  const acceptsLogin = (form: HTMLFormElement) => {
    if (!sameOriginAction(form.getAttribute('action')) ||
        form.method !== 'post') {
      return false;
    }
    // Form controls can be associated using a form attribute, including
    // submit controls that live outside the form subtree.
    const submitters = Array.from(document.querySelectorAll('button, input')).filter(
      (element): element is HTMLButtonElement | HTMLInputElement =>
        (element instanceof HTMLButtonElement || element instanceof HTMLInputElement) &&
        element.form === form && (element.type === 'submit' || element.type === 'image'),
    );
    return submitters.every(
      (button) => (!button.hasAttribute('formaction') || sameOriginAction(button.getAttribute('formaction'))) &&
        (!button.hasAttribute('formmethod') || button.formMethod.toLowerCase() === 'post'),
    );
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

  if (form && !acceptsLogin(form)) return {error: 'unsafeForm'};
  // Form-associated inputs can be located outside the form element.
  const usernames = form ? usernameCandidates(document.documentElement) : standaloneUsernames();
  if (usernames.length > 1 || (!form && usernames.length !== 1)) {
    return {error: 'ambiguousForm'};
  }
  const [username] = usernames;
  if (automatic && (document.visibilityState !== 'visible' || password.value || username?.value)) {
    return {error: 'autoFillSkipped'};
  }
  if (!credentials) return {ok: true};

  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setValue) return {error: 'ambiguousForm'};
  const fields: [HTMLInputElement, string][] = [[password, credentials.password]];
  if (username && credentials.username) fields.unshift([username, credentials.username]);
  for (const [input, value] of fields) setValue.call(input, value);
  for (const [input] of fields) {
    input.dispatchEvent(new Event('input', {bubbles: true, composed: true}));
    input.dispatchEvent(new Event('change', {bubbles: true}));
  }
  return {ok: true};
}
