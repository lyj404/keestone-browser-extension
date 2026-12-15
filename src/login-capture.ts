// Chromium injects this function into the isolated world of one document.
export function watchGeneratedLogin(href: string, id: string, password: string, expiresAt: number) {
  if (window.top !== window || location.href !== href) return;
  const context = globalThis as typeof globalThis & {keestoneLoginWatcher?: AbortController};
  context.keestoneLoginWatcher?.abort();
  const watcher = new AbortController();
  context.keestoneLoginWatcher = watcher;
  const timer = setTimeout(() => watcher.abort(), Math.max(0, expiresAt - Date.now()));
  watcher.signal.addEventListener('abort', () => clearTimeout(timer), {once: true});

  window.addEventListener('submit', (event) => {
    const form = event.target;
    if (!event.isTrusted || Date.now() >= expiresAt || !(form instanceof HTMLFormElement)) return;
    const submitter = event.submitter;
    const method = submitter?.getAttribute('formmethod') ?? form.method;
    const action = submitter?.getAttribute('formaction') ?? form.getAttribute('action');
    if (method.toLowerCase() !== 'post') return;
    try {
      if (new URL(action || location.href, document.baseURI).origin !== location.origin) return;
    } catch {
      return;
    }

    const inputs = Array.from(form.elements).filter((element): element is HTMLInputElement =>
      element instanceof HTMLInputElement && !element.matches(':disabled'));
    if (!inputs.some((input) => input.type === 'password' && input.value === password)) return;
    const candidates = inputs.filter((input) => ['text', 'email', 'tel'].includes(input.type) &&
      input.value.trim() && input.value.length <= 256);
    const marked = candidates.filter((input) => input.autocomplete.toLowerCase().split(/\s+/).includes('username'));
    const usernames = marked.length ? marked : candidates.filter((input) =>
      input.type === 'email' || input.type === 'tel' ||
      /user|account|email|login|phone/i.test(input.name || input.id));
    if (usernames.length !== 1) return;
    void chrome.runtime.sendMessage({
      action: 'captureGeneratedLogin', id, username: usernames[0].value,
    }).catch(() => {});
  }, {capture: true, signal: watcher.signal});
}
