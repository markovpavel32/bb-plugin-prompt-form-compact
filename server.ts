import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { DEFAULT_SETTINGS } from "./settings";

export default async function plugin(bb: BbPluginApi) {
  bb.settings.define({
    enabled: {
      type: "boolean",
      label: "Enable compact prompt form",
      description: "Master switch for compact composer sizing and auto-collapse.",
      default: DEFAULT_SETTINGS.enabled,
    },
    compactByDefault: {
      type: "boolean",
      label: "Compact single-line default",
      description: "Use tighter padding and a single-line initial height even while focused.",
      default: DEFAULT_SETTINGS.compactByDefault,
    },
    autoCollapse: {
      type: "boolean",
      label: "Auto-collapse when unfocused",
      description:
        "Collapse the thread composer into a slim bar whenever it loses focus, draft or not. Desktop only: bb's own compact layout already folds the composer on a phone or a narrow window, and the plugin leaves that layout alone.",
      default: DEFAULT_SETTINGS.autoCollapse,
    },
  });

  bb.log.info("loaded");
}
