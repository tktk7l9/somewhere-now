// Rebuilding controls without dropping keyboard focus.
//
// The panel's buttons are rebuilt on every redraw (their pressed state, label and target change),
// and the screen redraws on every press, every minute and whenever the live state changes. The
// button that was just pressed therefore vanished under the keyboard user, who started over from
// the top of the page (WCAG 2.4.3, SHIG 94). Controls that mean the same thing before and after a
// rebuild carry the same key, and focus moves to the new one.

/** Names what a control is for, so that its replacement can be found. */
export function keyed<T extends HTMLElement>(control: T, key: string): T {
  control.dataset["focusKey"] = key;
  return control;
}

/** Runs `rebuild`, then gives focus back to the control in `host` with the same key, if any. */
export function rebuildKeepingFocus(host: HTMLElement, rebuild: () => void): void {
  const active = document.activeElement;
  const key =
    active instanceof HTMLElement && host.contains(active) ? active.dataset["focusKey"] : undefined;
  rebuild();
  if (key === undefined) return;
  const successor = [...host.querySelectorAll<HTMLElement>("[data-focus-key]")].find(
    (control) => control.dataset["focusKey"] === key,
  );
  successor?.focus({ preventScroll: true });
}
