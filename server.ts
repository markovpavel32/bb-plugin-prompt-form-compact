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
      label: "Collapse while reading history",
      description:
        "The composer shrinks as you scroll up and expands as you return to the bottom. A manual fold stays closed until you focus the editor.",
      default: DEFAULT_SETTINGS.autoCollapse,
    },
  });

  bb.log.info("loaded");
}
