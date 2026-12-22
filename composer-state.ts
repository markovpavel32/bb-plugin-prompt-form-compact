import { autoCollapseAllowed, watchNativeComposerClient } from "./viewport";

export interface ComposerSdkState {
  isSubmitting: boolean;
}

const COLLAPSED_ATTR = "data-pfc-collapsed";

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
  // Start open before BB autofocus. Only a reading gesture or the fold button closes it.
  const folded = new WeakMap<HTMLElement, "manual" | { distance: number; range: number; height: number }>();
  const composersByViewport = new WeakMap<HTMLElement, HTMLElement>();
  const editing = new WeakSet<HTMLElement>();
  // bb's own compact client (phone, or a window under 768 px): bb collapses and
  // handles taps there. Animate the resulting height without changing state.
  let nativeClient = false;

  const isAutoCollapseActive = (): boolean => {
    const root = document.documentElement;
    return autoCollapseAllowed({
      enabled: root.getAttribute("data-pfc-enabled") === "true",
      autoCollapse: root.getAttribute("data-pfc-auto-collapse") === "true",
      nativeClient,
    });
  };

  // Measure only on an actual fold, never on a keystroke. A second toggle
  // starts from the visible frame, even if the previous one is still moving.
  const folds = new Map<HTMLElement, Animation>();
  const animateNative = (host: HTMLElement, from: number): void => {
    const target = host;
    const to = target.getBoundingClientRect().height;
    if (!to || Math.abs(to - from) < 1) return;
    // The soft keyboard can change available height during expansion.
    // Where supported, let the expanding endpoint follow the editor.
    const fluid = to > from &&
      getComputedStyle(target).getPropertyValue("interpolate-size") === "allow-keywords";
    const clip = { overflow: "clip", overflowClipMargin: "4px" };
    const animation = target.animate(
      [{ ...clip, height: from + "px" }, { ...clip, height: fluid ? "auto" : to + "px" }],
      { duration: 165, easing: "cubic-bezier(.25,.55,.3,1)" },
    );
    folds.set(host, animation);
    // Expanding a long mobile draft can spend the first frame reflowing
    // paragraphs. Hold the starting size until the next paint.
    if (to > from) {
      animation.pause();
      window.requestAnimationFrame(() => {
        if (folds.get(host) === animation) animation.play();
      });
    }
    const release = () => {
      if (folds.get(host) === animation) folds.delete(host);
    };
    animation.onfinish = animation.oncancel = release;
  };

  // Keep the expanded layout until the last frame. Applying the compact
  // flex row at the start teleports the editor and send button to its centre.
  const desktop = new Map<HTMLElement, { closing: boolean; scrubbing: boolean; effects: Animation[]; stop: () => void }>();
  const scrubDuration = 200;
  const toggleFold = (host: HTMLElement, collapsed: boolean, progress?: number): void => {
    const current = desktop.get(host);
    const previous = host.getAttribute(COLLAPSED_ATTR);
    if (progress === 0 || progress === 1) {
      current?.stop();
      host.setAttribute(COLLAPSED_ATTR, String(progress === 1));
      return;
    }
    if (progress === undefined && !current && previous === String(collapsed)) return;
    const seek = (effects: Animation[]) => {
      for (const effect of effects) {
        effect.pause();
        effect.currentTime = (progress ?? 0) * scrubDuration;
      }
    };
    if (current?.scrubbing && progress !== undefined) {
      seek(current.effects);
      return;
    }
    const main = host.querySelector<HTMLElement>("[data-promptbox-main]");
    const row = main?.querySelector<HTMLElement>("[data-promptbox-action-row]");
    const controls = row?.querySelector<HTMLElement>("[data-promptbox-standard-actions]:not([data-promptbox-expanded-only])");
    if (previous === null || !main?.animate || !row || !controls ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
        host.querySelector("[data-promptbox-voice-active], [data-promptbox-compact]")) {
      current?.stop();
      host.setAttribute(COLLAPSED_ATTR, String(collapsed));
      return;
    }
    if (current) {
      if (current.scrubbing) {
        current.scrubbing = false;
        current.closing = collapsed;
        for (const effect of current.effects) {
          effect.playbackRate = collapsed ? 1 : -1;
          effect.play();
        }
      } else if (current.closing !== collapsed) {
        current.closing = collapsed;
        for (const effect of current.effects) effect.reverse();
      }
      return;
    }

    host.setAttribute(COLLAPSED_ATTR, "false");
    const height = main.getBoundingClientRect().height;
    const rail = controls.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    if (!height || !box.height) {
      host.setAttribute(COLLAPSED_ATTR, String(collapsed));
      return;
    }
    const slim = getComputedStyle(main).getPropertyValue("--pfc-collapsed-height").trim() || "2.375rem";
    main.style.setProperty("--pfc-bar", box.height + "px");
    main.style.setProperty("--pfc-rail", (box.right - rail.left + 6) + "px");
    main.setAttribute("data-pfc-moving", "");
    const scrubbing = progress !== undefined;
    const timing: KeyframeAnimationOptions = scrubbing ? {
      duration: scrubDuration, easing: "linear", fill: "both",
    } : {
      // Opening plays the keyframes backwards. Mirror its easing as well
      // so a click starts revealing the editor on the very next frame.
      duration: collapsed ? 235 : 185,
      easing: collapsed ? "cubic-bezier(.36,.04,.22,1)" : "cubic-bezier(.68,0,.8,.67)",
      direction: collapsed ? "normal" : "reverse", fill: "both",
    };
    const movement = main.animate([{ height: height + "px" }, { height: slim }], timing);
    const effects = [movement];
    const dx = box.right - rail.right;
    const dy = box.bottom - (rail.top + rail.height / 2);
    effects.push(row.animate([
      { transform: "translate(0,0)" },
      { transform: `translate(calc(${dx}px - .4375rem), calc(${dy}px - ${slim} / 2))` },
    ], timing));
    for (const item of main.querySelectorAll<HTMLElement>("[data-promptbox-expanded-only]")) {
      effects.push(item.animate([{ opacity: 1 }, { opacity: 0, offset: .62 }, { opacity: 0 }], timing));
    }
    const stop = () => {
      desktop.delete(host);
      for (const effect of effects) effect.cancel();
      main.removeAttribute("data-pfc-moving");
      main.style.removeProperty("--pfc-bar");
      main.style.removeProperty("--pfc-rail");
    };
    const state = { closing: collapsed, effects, stop, scrubbing };
    if (scrubbing) seek(effects);
    desktop.set(host, state);
    movement.onfinish = () => {
      if (desktop.get(host) !== state || movement.playState !== "finished") return;
      host.setAttribute(COLLAPSED_ATTR, String(state.closing));
      stop();
    };
  };

  // BB owns the mobile keyboard, focus and compact state. Remember the
  // painted height before BB replaces the multiline draft and removes its
  // footer. Only a change of compact mode starts a transition.
  const nativeHeights = new WeakMap<Element, number>();
  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(entries => {
    for (const entry of entries) {
      nativeHeights.set(entry.target, entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height);
    }
  });
  const onNativeChange = (records: MutationRecord[]): void => {
    for (const record of records) {
      const form = record.target as HTMLElement;
      const host = form.closest<HTMLElement>("[data-pfc-native-motion]");
      if (!host || !host.isConnected) continue;
      const previous = folds.get(host);
      // After BB swaps the toolbar, even an in-flight auto height already
      // resolves against the new content. Use the last rendered frame.
      const from = nativeHeights.get(host);
      previous?.cancel();
      folds.delete(host);
      if (!from || !host.animate || hasActiveVoice(host) ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) continue;
      animateNative(host, from);
    }
  };
  const tracked = new Map<HTMLElement, MutationObserver>();
  const trackNative = (composers: NodeListOf<HTMLElement>): void => {
    const root = document.documentElement.dataset;
    const enabled = nativeClient && sizes && root.pfcEnabled === "true" && root.pfcAutoCollapse === "true";
    for (const [host, changes] of tracked) {
      if (enabled && host.isConnected) continue;
      changes.disconnect();
      sizes?.unobserve(host);
      nativeHeights.delete(host);
      host.removeAttribute("data-pfc-native-motion");
      folds.get(host)?.cancel();
      folds.delete(host);
      tracked.delete(host);
    }
    if (!enabled) return;
    for (const host of composers) {
      if (tracked.has(host)) continue;
      const changes = new MutationObserver(onNativeChange);
      changes.observe(host, { attributes: true, subtree: true, attributeFilter: ["data-promptbox-compact"] });
      tracked.set(host, changes);
      host.setAttribute("data-pfc-native-motion", "");
      sizes?.observe(host);
    }
  };

  const evaluateComposer = (followUpEl: HTMLElement): void => {
    if (!isAutoCollapseActive()) {
      folded.delete(followUpEl);
      desktop.get(followUpEl)?.stop();
      if (tracked.has(followUpEl)) return;
      folds.get(followUpEl)?.cancel();
      folds.delete(followUpEl);
      followUpEl.removeAttribute(COLLAPSED_ATTR);
      return;
    }

    const viewport = followUpEl.closest<HTMLElement>("[data-page-scroll-viewport]");
    if (viewport) composersByViewport.set(viewport, followUpEl);
    const appComposerEl = followUpEl.closest<HTMLElement>("[data-app-composer]") ?? followUpEl;
    const sdk = sdkStates.get(appComposerEl);

    const activeEl = document.activeElement;
    // A button receives focus between pointerdown and click. Expanding
    // now would move the target before pointerup and lose the action.
    const focusedAction = (desktop.get(followUpEl)?.closing || followUpEl.getAttribute(COLLAPSED_ATTR) === "true") &&
      activeEl?.closest("[data-promptbox-action-row] button, [data-promptbox-action-row] [role=button]");
    if (activeEl && appComposerEl.contains(activeEl) && !focusedAction) folded.delete(followUpEl);

    const shouldStayExpanded =
      !folded.has(followUpEl) ||
      sdk?.isSubmitting ||
      hasActiveVoice(followUpEl) ||
      isDraggingFiles ||
      hasOpenControl(appComposerEl);

    if (desktop.get(followUpEl)?.scrubbing && !shouldStayExpanded) return;
    if (shouldStayExpanded && folded.get(followUpEl) !== "manual") folded.delete(followUpEl);
    toggleFold(followUpEl, !shouldStayExpanded);
  };

  const recomputeAll = (): void => {
    rafId = null;
    if (signal.aborted) return;
    const composers = document.querySelectorAll<HTMLElement>("[data-follow-up-composer]");
    for (const [host, state] of desktop) {
      if (!host.isConnected) state.stop();
    }
    trackNative(composers);
    for (let i = 0; i < composers.length; i += 1) {
      evaluateComposer(composers[i]);
    }
  };

  const scheduleRecompute = (): void => {
    if (signal.aborted || rafId !== null) return;
    rafId = window.requestAnimationFrame(recomputeAll);
  };

  recomputeCallback = scheduleRecompute;

  const onFocusIn = (event: FocusEvent): void => {
    if (!(event.target instanceof Element)) return;
    const host = event.target.closest<HTMLElement>("[data-follow-up-composer]");
    if (host) evaluateComposer(host);
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (!isAutoCollapseActive() || !(event.target instanceof Element)) return;
    const host = event.target.closest<HTMLElement>("[data-follow-up-composer]");
    if (!host || event.target.closest("button, a, input, textarea, [role='button']")) return;
    editing.add(host);
    if (!desktop.get(host)?.closing && host.getAttribute(COLLAPSED_ATTR) !== "true") return;
    folded.delete(host);
    toggleFold(host, false);
    const editor = host.querySelector<HTMLElement>(".ProseMirror[contenteditable]");
    if (editor && document.activeElement !== editor) editor.focus({ preventScroll: true });
  };

  const canFold = (host: HTMLElement): boolean => {
    const app = host.closest<HTMLElement>("[data-app-composer]") ?? host;
    return !hasActiveVoice(host) && !isDraggingFiles && !sdkStates.get(app)?.isSubmitting && !hasOpenControl(app);
  };

  const onCollapseClick = (event: MouseEvent): void => {
    if (!(event.target instanceof Element) || !isAutoCollapseActive()) return;
    const host = event.target.closest('form[data-promptbox] button[aria-label="Collapse prompt box"]')
      ?.closest<HTMLElement>("[data-follow-up-composer]");
    if (!host || !canFold(host)) return;
    event.preventDefault();
    event.stopPropagation();
    folded.set(host, "manual");
    const active = document.activeElement;
    if (active instanceof HTMLElement && host.contains(active)) active.blur();
    toggleFold(host, true);
  };

  // Only count actual transcript movement in the direction of a recent wheel
  // gesture. Layout changes, streamed messages and scrolling a code block alone
  // must not change the composer. Each split owns its own gesture.
  const gestures = new WeakMap<HTMLElement, {
    host: HTMLElement; time: number; top: number; direction: number; pending: number;
  }>();
  const onWheel = (event: WheelEvent): void => {
    if (!event.isTrusted || event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
        !isAutoCollapseActive() || !(event.target instanceof Element)) return;
    const target = event.target;
    if (target.closest("[data-scroll-footer], [data-app-composer]")) return;
    const viewport = target.closest<HTMLElement>("[data-page-scroll-viewport]");
    if (!viewport) return;
    const host = composersByViewport.get(viewport);
    if (!host?.isConnected || folded.get(host) === "manual") return;
    const thread = target.closest<HTMLElement>("[data-thread-scroller]");
    const scroller = thread && thread.scrollHeight > thread.clientHeight &&
      /auto|scroll/.test(getComputedStyle(thread).overflowY) ? thread : viewport;
    const direction = Math.sign(event.deltaY);
    if (direction > 0 && !folded.has(host)) {
      gestures.delete(scroller);
      return;
    }
    const last = gestures.get(scroller);
    if (last && last.host === host && last.direction === direction && event.timeStamp - last.time < 250) {
      last.time = event.timeStamp;
    } else {
      gestures.set(scroller, { host, time: event.timeStamp, top: scroller.scrollTop, direction, pending: 0 });
    }
  };

  const onScroll = (event: Event): void => {
    const scroller = event.target;
    if (!(scroller instanceof HTMLElement)) return;
    const gesture = gestures.get(scroller);
    if (!gesture || event.timeStamp - gesture.time > 200 || !isAutoCollapseActive()) return;
    const { host, direction, top } = gesture;
    const current = Math.max(0, scroller.scrollTop);
    gesture.top = current;
    let moved = (current - top) * direction;
    if (moved <= 0 || !host.isConnected) return;
    let reading = folded.get(host);
    const motion = desktop.get(host);
    if (reading === "manual" || (motion && !motion.scrubbing)) return;
    const gap = Math.max(0, scroller.scrollHeight - scroller.clientHeight - current);
    if (!reading) {
      if (direction > 0 || !canFold(host) || window.getSelection()?.isCollapsed === false) return;
      // Tiny trackpad movements should not dismiss the initial caret.
      gesture.pending += moved;
      if (gesture.pending < 4) return;
      moved = gesture.pending;
      gesture.pending = 0;
      const active = document.activeElement;
      if (active instanceof HTMLElement && host.contains(active)) {
        // Only a pristine autofocused editor can yield focus to reading.
        if (editing.has(host) || !active.matches(".ProseMirror[contenteditable]") ||
            active.textContent?.trim() || active.querySelector("img, [contenteditable=false]")) return;
        active.blur();
      }
      const height = host.offsetHeight;
      // A tall draft must not shrink faster than the user scrolls.
      reading = { distance: 0, range: Math.max(100, height), height };
      folded.set(host, reading);
    }
    const { range, distance, height } = reading;
    if (direction < 0 && distance === range) return;
    // The footer itself changes scrollHeight. Add its lost height back when
    // measuring the return trip, otherwise unfolding feeds into the next frame.
    let next = Math.max(0, Math.min(range, distance - direction * moved));
    if (direction > 0) {
      if (gap <= 1) next = 0;
      else if (distance === range) next = Math.min(range, gap + Math.max(0, height - host.offsetHeight));
    }
    if (next === distance) return;
    reading.distance = next;
    if (next === 0) folded.delete(host);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const progress = reduced ? Number(next === range) : next / range;
    toggleFold(host, true, progress);
    if (next === 0 && gap <= 1) scroller.scrollTop = scroller.scrollHeight;
  };

  const onInputOrKey = (event: Event): void => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const host = target?.closest<HTMLElement>("[data-follow-up-composer]");
    if (host) {
      editing.add(host);
      // Typing and paste must immediately use the intrinsic editor height.
      desktop.get(host)?.stop();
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
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("click", onCollapseClick, true);
  document.addEventListener("wheel", onWheel, { capture: true, passive: true });
  document.addEventListener("scroll", onScroll, true);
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
        // and they are the only place a composer can appear.
        const target = m.target instanceof Element ? m.target : null;
        if (
          target === document.body ||
          (target !== null && target.closest("[data-app-composer]") !== null)
        ) {
          scheduleRecompute();
          return;
        }
        // Find composers mounted or removed below an ordinary container.
        for (let j = 0; j < m.addedNodes.length; j += 1) {
          const n = m.addedNodes[j];
          if (
            n instanceof Element &&
            (n.matches("[data-follow-up-composer]") ||
              n.querySelector("[data-follow-up-composer]") !== null)
          ) {
            scheduleRecompute();
            return;
          }
        }
        for (let j = 0; j < m.removedNodes.length; j += 1) {
          const n = m.removedNodes[j];
          if (
            n instanceof Element &&
            (n.matches("[data-follow-up-composer]") ||
              n.querySelector("[data-follow-up-composer]") !== null)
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
    for (const state of desktop.values()) state.stop();
    if (next) {
      // Crossing into bb's compact client with the plugin's fold still applied
      // would leave a stale collapsed bar behind, so drop it here rather than
      // waiting for the next recompute.
      for (const animation of folds.values()) animation.cancel();
      folds.clear();
      const foldedHosts = document.querySelectorAll<HTMLElement>(`[${COLLAPSED_ATTR}]`);
      for (let i = 0; i < foldedHosts.length; i += 1) {
        foldedHosts[i].removeAttribute(COLLAPSED_ATTR);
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
    for (const state of desktop.values()) state.stop();
    for (const animation of folds.values()) animation.cancel();
    folds.clear();
    stopListeningToViewport();
    observer.disconnect();
    sizes?.disconnect();
    for (const [host, changes] of tracked) {
      changes.disconnect();
      host.removeAttribute("data-pfc-native-motion");
    }
    tracked.clear();
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    clearDragResetTimer();
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("click", onCollapseClick, true);
    document.removeEventListener("wheel", onWheel, true);
    document.removeEventListener("scroll", onScroll, true);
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
