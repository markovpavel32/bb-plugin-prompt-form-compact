import "./app.css";
import { useEffect, useRef } from "react";
import { definePluginApp, useComposer, useSettings } from "@get-bb/plugin-sdk/app";
import { resolveSettings } from "./settings";
import {
  clearComposerSdkState,
  mountComposerState,
  updateComposerSdkState,
} from "./composer-state";

const ROOT_ATTRIBUTES = [
  "data-pfc-enabled",
  "data-pfc-compact",
  "data-pfc-auto-collapse",
] as const;

function SettingsSyncOverlay() {
  const { values, isLoading } = useSettings();
  const settings = resolveSettings(values as Record<string, unknown> | undefined);

  useEffect(() => {
    const root = document.documentElement;
    if (isLoading) {
      // Apply defaults immediately so there is no layout jump while settings hydrate.
      root.setAttribute("data-pfc-enabled", String(settings.enabled));
      root.setAttribute("data-pfc-compact", String(settings.compactByDefault));
      root.setAttribute("data-pfc-auto-collapse", String(settings.autoCollapse));
      return;
    }

    root.setAttribute("data-pfc-enabled", String(settings.enabled));
    root.setAttribute("data-pfc-compact", String(settings.compactByDefault));
    root.setAttribute("data-pfc-auto-collapse", String(settings.autoCollapse));

    return () => {
      for (const attr of ROOT_ATTRIBUTES) {
        root.removeAttribute(attr);
      }
    };
  }, [
    isLoading,
    settings.enabled,
    settings.compactByDefault,
    settings.autoCollapse,
  ]);

  return null;
}

/**
 * Invisible composer action anchor that reports BB's exact reactive draft state
 * (isEmpty, attachmentCount, isSubmitting, scope) to the content script.
 */
function ComposerStateAnchor() {
  const composer = useComposer();
  const ref = useRef<HTMLSpanElement>(null);
  const { isSubmitting } = composer;

  useEffect(() => {
    const appComposer = ref.current?.closest<HTMLElement>("[data-app-composer]") ?? null;
    if (!appComposer) return;
    updateComposerSdkState(appComposer, { isSubmitting });
  }, [isSubmitting]);

  useEffect(() => {
    const el = ref.current;
    return () => {
      const appComposer = el?.closest<HTMLElement>("[data-app-composer]") ?? null;
      if (appComposer) {
        clearComposerSdkState(appComposer);
      }
    };
  }, []);

  return <span ref={ref} data-pfc-anchor="" style={{ display: "none" }} aria-hidden="true" />;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "prompt-form-compact-settings",
    component: SettingsSyncOverlay,
  });

  app.composer.customize({
    id: "prompt-form-compact-state",
    scopes: ["thread", "queued-message", "new-thread"],
    actions: [
      {
        id: "state-anchor",
        component: ComposerStateAnchor,
      },
    ],
  });

  app.contentScripts.register({
    id: "prompt-form-compact-controller",
    mount: ({ signal }) => mountComposerState(signal),
  });
});
