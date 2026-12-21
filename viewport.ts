// When bb itself treats this client as a phone.
//
// bb's thread composer reads two signals: a viewport narrower than 768 px
// (`me` in the composer host) and a coarse pointer (`he`, which starts the
// composer collapsed and lets the soft keyboard drive the layout). In that mode
// bb is already the one collapsing, and it unmounts its own footer while
// collapsed. A second collapse from this plugin fights that layout, and on a
// phone it folds the bar on every blur — including the blur that dismisses the
// keyboard. So the plugin is active only on a wide, fine-pointer client, and it
// follows the viewport when the window changes.

const NATIVE_COMPOSER_QUERIES = ["(max-width: 767px)", "(pointer: coarse)"] as const;

export function isNativeComposerClient(matches: (query: string) => boolean): boolean {
  return NATIVE_COMPOSER_QUERIES.some((query) => matches(query));
}

export function autoCollapseAllowed(input: {
  enabled: boolean;
  autoCollapse: boolean;
  nativeClient: boolean;
}): boolean {
  return input.enabled && input.autoCollapse && !input.nativeClient;
}

/**
 * Calls back with the current answer now, and again whenever the client crosses
 * the line in either direction (a window resized under 768 px, a tablet whose
 * pointer flips, a phone rotated). Returns the unsubscribe.
 */
export function watchNativeComposerClient(onChange: (nativeClient: boolean) => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    onChange(false);
    return () => {};
  }
  const lists = NATIVE_COMPOSER_QUERIES.map((query) => window.matchMedia(query));
  const report = () => onChange(lists.some((list) => list.matches));
  for (const list of lists) list.addEventListener("change", report);
  report();
  return () => {
    for (const list of lists) list.removeEventListener("change", report);
  };
}
