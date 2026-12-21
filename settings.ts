export interface CompactPromptSettings {
  enabled: boolean;
  compactByDefault: boolean;
  autoCollapse: boolean;
}

/**
 * `collapseFooter` is gone on purpose: it folded bb's status row (branch, model,
 * permission, context ring) while the composer was collapsed, and a stored
 * `collapseFooter: true` from an older build must not bring that back. The key
 * is simply not read any more, so an old value has no effect.
 */
export const DEFAULT_SETTINGS: CompactPromptSettings = {
  enabled: true,
  compactByDefault: true,
  autoCollapse: true,
};

export function resolveSettings(raw: Record<string, unknown> | null | undefined): CompactPromptSettings {
  const source = raw ?? {};
  return {
    enabled: typeof source.enabled === "boolean" ? source.enabled : DEFAULT_SETTINGS.enabled,
    compactByDefault:
      typeof source.compactByDefault === "boolean"
        ? source.compactByDefault
        : DEFAULT_SETTINGS.compactByDefault,
    autoCollapse:
      typeof source.autoCollapse === "boolean" ? source.autoCollapse : DEFAULT_SETTINGS.autoCollapse,
  };
}
