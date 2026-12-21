import { autoCollapseAllowed, watchNativeComposerClient } from "./viewport";

export interface ComposerSdkState {
  isSubmitting: boolean;
}

const COLLAPSED_ATTR = "data-pfc-collapsed";
const FOCUS_OUT_GRACE_MS = 120;

const sdkStates = new WeakMap<HTMLElement, ComposerSdkState>();
let recomputeCallback: (() => void) | null = null;

export function updateComposerSdkState(appComposerEl: HTMLElement, state: ComposerSdkState): void {
  const prev = sdkStates.get(appComposerEl);
  if (prev && prev.isSubmitting === state.isSubmitting) {
    return;
  }
  sdkStates.set(appComposerEl, state);
  recomputeCallback?.();
}

export function clearComposerSdkState(appComposerEl: HTMLElement): void {
  sdkStates.delete(appComposerEl);
  recomputeCallback?.();
}

function hasOpenControl(composerEl: HTMLElement): boolean {
  return composerEl.querySelector('[aria-expanded="true"], [data-state="open"]') !== null;
}

function hasOpenFloatingMenu(): boolean {
  return (
    document.querySelector(
      '[data-radix-popper-content-wrapper], [role="listbox"], [role="menu"]',
    ) !== null
  );
}

function hasActiveVoice(composerEl: HTMLElement): boolean {
  return composerEl.querySelector("[data-promptbox-voice-active]") !== null;
}

function isFileDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  for (let i = 0; i < types.length; i += 1) {
    if (types[i] === "Files") return true;
  }
  return false;
}

export function mountComposerState(signal: AbortSignal): () => void {
  let isDraggingFiles = false;
  let dragDepth = 0;
  let dragResetTimer: number | null = null;
  let rafId: number | null = null;
  let lastInteracted: HTMLElement | null = null;
  // bb's own compact client (phone, or a window under 768 px): bb collapses and
  // handles taps there, so this controller leaves the layout alone.
  let nativeClient = false;
  const graceTimers = new WeakMap<HTMLElement, number>();
  const inGrace = new WeakSet<HTMLElement>();

  const isAutoCollapseActive = (): boolean => {
    const root = document.documentElement;
    return autoCollapseAllowed({
      enabled: root.getAttribute("data-pfc-enabled") === "true",
      autoCollapse: root.getAttribute("data-pfc-auto-collapse") === "true",
      nativeClient,
    });
  };

  const evaluateComposer = (followUpEl: HTMLElement): void => {
    if (!isAutoCollapseActive()) {
      followUpEl.removeAttribute(COLLAPSED_ATTR);
      return;
    }

    const appComposerEl = followUpEl.closest<HTMLElement>("[data-app-composer]") ?? followUpEl;
    const sdk = sdkStates.get(appComposerEl);

    const activeEl = document.activeElement;
    const isFocused = activeEl !== null && appComposerEl.contains(activeEl);
    // Blur alone collapses the composer, draft or not: a collapsed bar still shows
    // the first line of the draft with an ellipsis, and any pointer/focus brings it back.
    const isSubmitting = sdk ? sdk.isSubmitting : false;
    const voiceActive = hasActiveVoice(followUpEl);
    const controlOpen = hasOpenControl(appComposerEl);
    const floatingForThis =
      lastInteracted === followUpEl && hasOpenFloatingMenu();

    const shouldStayExpanded =
      isFocused ||
      inGrace.has(followUpEl) ||
      isSubmitting ||
      voiceActive ||
      isDraggingFiles ||
      controlOpen ||
      floatingForThis;

    const next = shouldStayExpanded ? "false" : "true";
    if (followUpEl.getAttribute(COLLAPSED_ATTR) !== next) {
      followUpEl.setAttribute(COLLAPSED_ATTR, next);
    }
  };

  const recomputeAll = (): void => {
    rafId = null;
    if (signal.aborted) return;
    const composers = document.querySelectorAll<HTMLElement>("[data-follow-up-composer]");
    for (let i = 0; i < composers.length; i += 1) {
      evaluateComposer(composers[i]);
    }
  };

  const scheduleRecompute = (): void => {
    if (signal.aborted || rafId !== null) return;
    rafId = window.requestAnimationFrame(recomputeAll);
  };

  recomputeCallback = scheduleRecompute;

  const clearGrace = (el: HTMLElement): void => {
    const existing = graceTimers.get(el);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      graceTimers.delete(el);
    }
    inGrace.delete(el);
  };

  const startGrace = (el: HTMLElement): void => {
    clearGrace(el);
    inGrace.add(el);
    const timer = window.setTimeout(() => {
      graceTimers.delete(el);
      inGrace.delete(el);
      scheduleRecompute();
    }, FOCUS_OUT_GRACE_MS);
    graceTimers.set(el, timer);
  };

  const onFocusIn = (event: FocusEvent): void => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const followUp = target?.closest<HTMLElement>("[data-follow-up-composer]") ?? null;
    if (followUp) {
      lastInteracted = followUp;
      clearGrace(followUp);
      evaluateComposer(followUp);
    } else {
      scheduleRecompute();
    }
  };

  const onFocusOut = (event: FocusEvent): void => {
    if (nativeClient) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const followUp = target?.closest<HTMLElement>("[data-follow-up-composer]") ?? null;
    if (!followUp) return;

    const nextTarget = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
    const appComposer = followUp.closest<HTMLElement>("[data-app-composer]") ?? followUp;
    if (nextTarget && appComposer.contains(nextTarget)) {
      return;
    }
    startGrace(followUp);
  };

  const onPointerDown = (event: PointerEvent): void => {
    // On a phone a tap is bb's: it expands the composer itself, and a second
    // handler here would fight the keyboard and the native fold.
    if (nativeClient) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const followUp = target?.closest<HTMLElement>("[data-follow-up-composer]") ?? null;
    if (!followUp) {
      if (
        lastInteracted &&
        !target?.closest('[data-radix-popper-content-wrapper], [role="listbox"], [role="menu"]')
      ) {
        lastInteracted = null;
        scheduleRecompute();
      }
      return;
    }

    lastInteracted = followUp;
    if (followUp.getAttribute(COLLAPSED_ATTR) === "true") {
      // Expand immediately on pointer interaction; if clicking non-button area, focus the editor.
      clearGrace(followUp);
      followUp.setAttribute(COLLAPSED_ATTR, "false");
      if (!target?.closest("button, a, input, textarea, [role='button']")) {
        const editor = followUp.querySelector<HTMLElement>(".ProseMirror[contenteditable]");
        if (editor && document.activeElement !== editor) {
          editor.focus();
        }
      }
    }
  };

  const onInputOrKey = (event: Event): void => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest("[data-follow-up-composer]")) {
      scheduleRecompute();
    }
  };

  const clearDragResetTimer = (): void => {
    if (dragResetTimer !== null) {
      window.clearTimeout(dragResetTimer);
      dragResetTimer = null;
    }
  };

  const setDragging = (active: boolean): void => {
    if (isDraggingFiles === active) return;
    isDraggingFiles = active;
    scheduleRecompute();
  };

  const onDragEnter = (event: DragEvent): void => {
    if (!isFileDrag(event)) return;
    clearDragResetTimer();
    dragDepth += 1;
    setDragging(true);
  };

  const onDragOver = (event: DragEvent): void => {
    if (!isFileDrag(event)) return;
    clearDragResetTimer();
    if (!isDraggingFiles) {
      setDragging(true);
    }
  };

  const onDragLeave = (event: DragEvent): void => {
    if (!isDraggingFiles) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 || event.relatedTarget === null) {
      clearDragResetTimer();
      dragResetTimer = window.setTimeout(() => {
        dragResetTimer = null;
        dragDepth = 0;
        setDragging(false);
      }, 180);
    }
  };

  const onDropOrDragEnd = (): void => {
    clearDragResetTimer();
    dragDepth = 0;
    setDragging(false);
  };

  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("focusout", onFocusOut, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("input", onInputOrKey, true);
  document.addEventListener("compositionend", onInputOrKey, true);
  window.addEventListener("dragenter", onDragEnter, true);
  window.addEventListener("dragover", onDragOver, true);
  window.addEventListener("dragleave", onDragLeave, true);
  window.addEventListener("drop", onDropOrDragEnd, true);
  window.addEventListener("dragend", onDropOrDragEnd, true);

  const observer = new MutationObserver((mutations) => {
    for (let i = 0; i < mutations.length; i += 1) {
      const m = mutations[i];
      if (m.type === "attributes") {
        const target = m.target as HTMLElement;
        if (
          target === document.documentElement ||
          target.closest("[data-app-composer]") !== null
        ) {
          scheduleRecompute();
          return;
        }
      } else if (m.type === "childList") {
        // Only the mutated node's ancestry is inspected here. Descending from it
        // (`target.querySelector`) made every transcript update walk the whole
        // conversation; the added and removed nodes below are still searched,
        // and they are the only place a composer or a portal can appear.
        const target = m.target instanceof Element ? m.target : null;
        if (
          target === document.body ||
          (target !== null && target.closest("[data-app-composer]") !== null)
        ) {
          scheduleRecompute();
          return;
        }
        // Detect Radix poppers / menus opening or closing at body level.
        for (let j = 0; j < m.addedNodes.length; j += 1) {
          const n = m.addedNodes[j];
          if (
            n instanceof Element &&
            (n.matches("[data-follow-up-composer], [data-radix-popper-content-wrapper]") ||
              n.querySelector("[data-follow-up-composer], [data-radix-popper-content-wrapper]") !== null)
          ) {
            scheduleRecompute();
            return;
          }
        }
        for (let j = 0; j < m.removedNodes.length; j += 1) {
          const n = m.removedNodes[j];
          if (
            n instanceof Element &&
            (n.matches("[data-radix-popper-content-wrapper]") ||
              n.querySelector("[data-radix-popper-content-wrapper]") !== null)
          ) {
            scheduleRecompute();
            return;
          }
        }
      }
    }
  });

  const stopListeningToViewport = watchNativeComposerClient((next) => {
    if (next === nativeClient) return;
    nativeClient = next;
    if (next) {
      // Crossing into bb's compact client with the plugin's fold still applied
      // would leave a stale collapsed bar behind, so drop it here rather than
      // waiting for the next recompute.
      const folded = document.querySelectorAll<HTMLElement>(`[${COLLAPSED_ATTR}]`);
      for (let i = 0; i < folded.length; i += 1) {
        folded[i].removeAttribute(COLLAPSED_ATTR);
      }
    }
    scheduleRecompute();
  });

  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [
      "data-pfc-enabled",
      "data-pfc-compact",
      "data-pfc-auto-collapse",
    ],
  });

  if (document.body) {
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-promptbox-voice-active", "aria-expanded", "data-state"],
    });
  }

  scheduleRecompute();

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    recomputeCallback = null;
    stopListeningToViewport();
    observer.disconnect();
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    clearDragResetTimer();
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("focusout", onFocusOut, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("input", onInputOrKey, true);
    document.removeEventListener("compositionend", onInputOrKey, true);
    window.removeEventListener("dragenter", onDragEnter, true);
    window.removeEventListener("dragover", onDragOver, true);
    window.removeEventListener("dragleave", onDragLeave, true);
    window.removeEventListener("drop", onDropOrDragEnd, true);
    window.removeEventListener("dragend", onDropOrDragEnd, true);

    const nodes = document.querySelectorAll<HTMLElement>(`[${COLLAPSED_ATTR}]`);
    for (let i = 0; i < nodes.length; i += 1) {
      nodes[i].removeAttribute(COLLAPSED_ATTR);
    }
  };

  signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
