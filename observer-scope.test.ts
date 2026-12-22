// Scope gate for composer-state.ts. Counts work (nodes a selector walks,
// observer wake-ups, cheap closest/matches calls), not wall time, so the numbers
// are deterministic. Every composer here appears without the SDK anchor: the
// controller has to find it from the DOM alone.
import { afterEach, expect, it } from "bun:test";
import { Window } from "happy-dom";

const CHAT_START = Number(process.env.PFC_MESSAGES ?? 60);
const CHAT_GROWN = 600;

let win: Window | null = null;
let disposers: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposers) dispose();
  disposers = [];
  win?.close();
  win = null;
});

interface Counter {
  selectorCalls: number;
  walked: number;
  inChat: number;
  closestCalls: number;
  matchesCalls: number;
  wakeUps: number;
  records: number;
  recomputes: number;
}

const counter: Counter = {
  selectorCalls: 0,
  walked: 0,
  inChat: 0,
  closestCalls: 0,
  matchesCalls: 0,
  wakeUps: 0,
  records: 0,
  recomputes: 0,
};

function reset(): void {
  for (const key of Object.keys(counter) as Array<keyof Counter>) counter[key] = 0;
}

function messageMarkup(count: number): string {
  return Array.from(
    { length: count },
    (_, i) => `<div class="message"><div class="bubble"><p><span>${i}</span></p><p><span>b</span></p></div></div>`,
  ).join("");
}

const composerMarkup = (draft: string) =>
  `<div data-app-composer><div data-follow-up-composer>` +
  `<div class="ProseMirror" contenteditable="true"><p>${draft}</p></div>` +
  `<button type="button" aria-expanded="false" data-state="closed">tools</button>` +
  `</div></div>`;

// A Radix-style menu: the trigger stays in the composer, the content is
// portalled to <body>, so the composer host never contains it.
const portalMenuMarkup =
  '<div data-radix-popper-content-wrapper><div role="menu"><span>item</span></div></div>';

let muted = false;

const uncounted = <T>(read: () => T): T => {
  muted = true;
  try {
    return read();
  } finally {
    muted = false;
  }
};

const collapsed = () =>
  uncounted(
    () =>
      document.querySelector("[data-follow-up-composer]")?.getAttribute("data-pfc-collapsed") ?? null,
  );
const collapsedIn = (root: Element) =>
  uncounted(() => root.querySelector("[data-follow-up-composer]")?.getAttribute("data-pfc-collapsed") ?? null);
const editor = () => uncounted(() => document.querySelector("[data-follow-up-composer] .ProseMirror") as HTMLElement);
const list = () => uncounted(() => document.querySelector("[data-message-list]") as HTMLElement);
const trigger = () => uncounted(() => document.querySelector("[data-follow-up-composer] button") as HTMLElement);

function installDom(): void {
  win = new Window({ url: "http://localhost/" });
  const g = globalThis as unknown as Record<string, unknown>;
  for (const key of [
    "window",
    "document",
    "HTMLElement",
    "Element",
    "Node",
    "Event",
    "FocusEvent",
    "PointerEvent",
    "DragEvent",
  ]) {
    g[key] = (win as unknown as Record<string, unknown>)[key];
  }
  const RealObserver = (win as unknown as { MutationObserver: new (cb: MutationCallback) => MutationObserver })
    .MutationObserver;
  g.MutationObserver = class extends RealObserver {
    constructor(callback: MutationCallback) {
      super((mutations, observer) => {
        counter.wakeUps += 1;
        counter.records += mutations.length;
        callback(mutations, observer);
      });
    }
  };
  document.documentElement.setAttribute("data-pfc-enabled", "true");
  document.documentElement.setAttribute("data-pfc-auto-collapse", "true");
  document.body.innerHTML = `
    <div data-page-scroll-viewport>
      <div data-thread-scroller><div data-message-list>${messageMarkup(CHAT_START)}</div></div>
      ${composerMarkup("draft")}
    </div>
    <div data-plain-pane></div>
    <div data-icons><svg data-icon><g></g></svg></div>`;
  chatEl = document.querySelector("[data-message-list]") as HTMLElement;
  installHooks();
  installDocumentHooks();
}

// happy-dom shares Element.prototype between Window instances, so the hooks are
// installed once; a per-test install would stack wrappers and multiply counts.
let hooksInstalled = false;
let chatEl: HTMLElement | null = null;
let rawElementQuery: ((this: Element, selector: string) => Element[]) | null = null;
let rawDocumentQuery: ((this: Element, selector: string) => Element[]) | null = null;

// Counts the nodes a call has to consider, measured with the untouched
// querySelectorAll so the harness never recurses into its own counters.
const sizeOf = (node: object): number => {
  const raw = (node as unknown) === document ? rawDocumentQuery : rawElementQuery;
  if (raw === null) return 1;
  return raw.call(node as Element, "*").length + 1;
};

const countQuery = (name: "querySelector" | "querySelectorAll", receiver: Element, selector: string) => {
  counter.selectorCalls += 1;
  counter.walked += sizeOf(receiver);
  if (chatEl !== null && (receiver === chatEl || chatEl.contains(receiver))) {
    counter.inChat += sizeOf(receiver);
  }
  if ((receiver as unknown) === document && selector === "[data-follow-up-composer]") {
    counter.recomputes += 1;
  }
  void name;
};

function installHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  const proto = win!.Element.prototype as unknown as Record<string, unknown>;
  rawElementQuery = proto.querySelectorAll as (this: Element, selector: string) => Element[];
  for (const name of ["querySelector", "querySelectorAll"] as const) {
    const original = proto[name] as (this: Element, selector: string) => unknown;
    proto[name] = function (this: Element, selector: string) {
      // "*" is the harness measuring a subtree, not the plugin working.
      if (selector === "*" || muted) return original.call(this, selector);
      countQuery(name, this, selector);
      return original.call(this, selector);
    };
  }
  for (const name of ["closest", "matches"] as const) {
    const original = proto[name] as (this: Element, selector: string) => unknown;
    proto[name] = function (this: Element, selector: string) {
      if (muted) return original.call(this, selector);
      if (name === "closest") counter.closestCalls += 1;
      else counter.matchesCalls += 1;
      return original.call(this, selector);
    };
  }
}

// Each Window owns its document, so this one is per test.
function installDocumentHooks(): void {
  const doc = document as unknown as Record<string, unknown>;
  rawDocumentQuery = doc.querySelectorAll as (this: Element, selector: string) => Element[];
  for (const name of ["querySelector", "querySelectorAll"] as const) {
    const original = doc[name] as (this: Element, selector: string) => unknown;
    doc[name] = function (this: Element, selector: string) {
      if (selector === "*" || muted) return original.call(this, selector);
      countQuery(name, this, selector);
      return original.call(this, selector);
    };
  }
}

const frame = () => new Promise((resolve) => setTimeout(resolve, 40));
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

async function boot() {
  installDom();
  const state = await import("./composer-state");
  const controller = new AbortController();
  disposers.push(() => controller.abort());
  disposers.push(state.mountComposerState(controller.signal));
  await frame();
  return state;
}

it("control: the composer starts open before autofocus", async () => {
  await boot();
  expect(collapsed()).toBe("false");
  editor().focus();
  await frame();
  expect(collapsed()).toBe("false");
});

it("control: a composer added under an ordinary container starts open before any focus", async () => {
  await boot();
  const pane = uncounted(() => document.querySelector("[data-plain-pane]") as HTMLElement);

  // No SDK anchor involved: the node arrives inside a plain container that is
  // neither <body> nor inside [data-app-composer], so only the added-node search
  // can notice it.
  pane.innerHTML = composerMarkup("fresh");
  await frame();

  expect(collapsedIn(pane)).toBe("false");
});

it("control: a composer re-created inside its host is picked up", async () => {
  await boot();
  expect(collapsed()).toBe("false");
  const host = uncounted(() => document.querySelector("[data-app-composer]") as HTMLElement);
  const fresh = document.createElement("div");
  fresh.setAttribute("data-follow-up-composer", "");
  fresh.innerHTML = '<div class="ProseMirror" contenteditable="true"></div>';
  host.replaceChild(fresh, uncounted(() => document.querySelector("[data-follow-up-composer]") as HTMLElement));
  await frame();
  expect(collapsed()).toBe("false");
});

it("control: a composer remounted together with its host is picked up", async () => {
  await boot();
  const oldHost = uncounted(() => document.querySelector("[data-app-composer]") as HTMLElement);
  oldHost.remove();
  const threadView = document.createElement("div");
  threadView.innerHTML = composerMarkup("fresh");
  document.body.appendChild(threadView);
  await frame();
  expect(collapsedIn(threadView)).toBe("false");
});

it("control: an SVG childList does not schedule a recompute", async () => {
  await boot();
  const group = uncounted(() => document.querySelector("svg g") as Element);
  reset();
  const rect = uncounted(() => document.createElementNS("http://www.w3.org/2000/svg", "rect"));
  group.appendChild(rect);
  await frame();
  const svg = { ...counter };
  console.log(JSON.stringify({ svgChildList: svg }, null, 2));
  expect(svg.recomputes).toBe(0);
  // Only the added-node search runs, and it walks the rect itself and nothing else.
  expect(svg.walked).toBeLessThanOrEqual(1);
});

it("stays expanded through a menu interaction and a click in the conversation", async () => {
  await boot();
  editor().focus();
  trigger().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  editor().blur();
  await settle();
  expect(collapsed()).toBe("false");

  trigger().dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  trigger().click();
  const portal = document.createElement("div");
  portal.innerHTML = portalMenuMarkup;
  document.body.appendChild(portal.firstElementChild as Element);
  trigger().setAttribute("aria-expanded", "true");
  trigger().setAttribute("data-state", "open");
  await frame();

  // Focus can move outside the composer into the portalled picker.
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
  menu.tabIndex = -1;
  menu.focus();
  await frame();
  expect(collapsed()).toBe("false");

  uncounted(() => (document.querySelector("[data-radix-popper-content-wrapper]") as Element).remove());
  trigger().setAttribute("aria-expanded", "false");
  trigger().setAttribute("data-state", "closed");
  await frame();
  expect(collapsed()).toBe("false");
  list().click();
  await frame();
  expect(collapsed()).toBe("false");

  const form = document.createElement("form");
  form.setAttribute("data-promptbox", "");
  form.innerHTML = '<button type="button" aria-label="Collapse prompt box"></button>';
  editor().parentElement!.appendChild(form);
  form.querySelector("button")!.click();
  await frame();
  expect(collapsed()).toBe("true");
  editor().focus();
  await frame();
  expect(collapsed()).toBe("false");
});

it("control: the settings switch still drives the fold", async () => {
  await boot();
  expect(collapsed()).toBe("false");
  document.documentElement.setAttribute("data-pfc-auto-collapse", "false");
  await frame();
  expect(collapsed()).toBeNull();
  document.documentElement.setAttribute("data-pfc-auto-collapse", "true");
  await frame();
  expect(collapsed()).toBe("false");
});

it("transcript work is bounded and flat in chat length", async () => {
  await boot();
  const messages = list();

  const appendTen = async () => {
    reset();
    for (let i = 0; i < 10; i += 1) {
      const message = uncounted(() => {
        const el = document.createElement("div");
        el.className = "message";
        el.innerHTML = '<div class="bubble"><p><span>streamed</span></p><p><span>b</span></p></div>';
        return el;
      });
      messages.appendChild(message);
      await frame();
    }
    return { ...counter };
  };

  const atStart = await appendTen();

  // Grow the conversation, then repeat the exact same measurement.
  const grown = uncounted(() => {
    const el = document.createElement("div");
    el.innerHTML = messageMarkup(CHAT_GROWN - CHAT_START);
    return el;
  });
  messages.append(...uncounted(() => Array.from(grown.children)));
  await frame();
  const atGrown = await appendTen();

  const span = uncounted(() => messages.querySelector("span") as HTMLElement);
  const settled = collapsed();
  reset();
  span.textContent = "streamed text update";
  await frame();
  const streaming = { ...counter };

  reset();
  const fresh = uncounted(() => {
    const el = document.createElement("div");
    el.innerHTML = messageMarkup(CHAT_GROWN);
    return el;
  });
  messages.replaceChildren(...uncounted(() => Array.from(fresh.children)));
  await frame();
  const batch = { ...counter };

  console.log(
    JSON.stringify(
      {
        appendAtStart: atStart,
        appendAtGrown: atGrown,
        streamingText: streaming,
        replaceAllInOneFrame: batch,
        chatMessages: CHAT_GROWN,
        collapsedAfter: settled,
      },
      null,
      2,
    ),
  );

  // Chat updates never need a recompute: nothing composer- or portal-shaped is
  // added or removed.
  for (const [scenario, measured] of Object.entries({ atStart, atGrown, streaming, batch })) {
    expect({ scenario, recomputes: measured.recomputes }).toEqual({ scenario, recomputes: 0 });
  }
  // Appending a reply costs the same in a 60-message chat as in a 600-message one.
  expect(atGrown.walked).toBe(atStart.walked);
  expect(atGrown.selectorCalls).toBe(atStart.selectorCalls);
  expect(atGrown.walked).toBeLessThanOrEqual(10 * 8);
  // A streaming text replacement is not even an element insertion.
  expect(streaming.selectorCalls).toBe(0);
  // A full re-render is bounded per record, not by the size of the chat.
  expect(batch.walked / batch.records).toBeLessThanOrEqual(8);
  expect(settled).toBe("false");
});
