// Chromium loads this as a classic content script. Keep its state isolated
// per document, even when registrations for two ports match the same host.
(() => {
  const context = globalThis as typeof globalThis & {keestoneAutoFillStarted?: boolean};
  if (context.keestoneAutoFillStarted) return;
  context.keestoneAutoFillStarted = true;

  const filled = new WeakMap<HTMLInputElement, string>();
  let deferred = new WeakMap<HTMLInputElement, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let reschedule = false;
  let nextAttempt = 0;

  async function attempt() {
    timer = undefined;
    if (document.visibilityState !== 'visible') return;
    nextAttempt = Date.now() + 1500;
    const href = location.href;
    const password = Array.from(document.querySelectorAll<HTMLInputElement>('input[type=password]')).find(
      (input) => input.getClientRects().length > 0 && !input.disabled && !input.readOnly &&
        !input.value && filled.get(input) !== href && deferred.get(input) !== href,
    );
    if (!password) return;
    busy = true;
    try {
      const result = await chrome.runtime.sendMessage({action: 'autoFill', href});
      if (result?.filled) filled.set(password, href);
      else if (result?.waitForFocus) deferred.set(password, href);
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
  window.addEventListener('pageshow', schedule);
  window.addEventListener('hashchange', schedule);
  window.addEventListener('popstate', schedule);
  window.addEventListener('focus', onFocus);
  schedule();
})();
