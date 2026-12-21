// The one decision that keeps this plugin off a phone: bb's own compact client
// is a narrow viewport or a coarse pointer, and there the plugin must not add a
// second collapse on top of bb's. `bun test` runs this file; it is not part of
// the plugin bundle or of `tsc` (tsconfig lists the shipped files).
import { describe, expect, it } from "bun:test";
import { autoCollapseAllowed, isNativeComposerClient } from "./viewport";

const queryOf = (matches: readonly string[]) => (query: string) => matches.includes(query);

describe("isNativeComposerClient", () => {
  it("treats bb's own compact viewport as the phone layout", () => {
    expect(isNativeComposerClient(queryOf(["(max-width: 767px)"]))).toBe(true);
  });

  it("treats a coarse pointer as the phone layout even on a wide window", () => {
    expect(isNativeComposerClient(queryOf(["(pointer: coarse)"]))).toBe(true);
  });

  it("leaves a wide, fine-pointer desktop alone", () => {
    expect(isNativeComposerClient(queryOf([]))).toBe(false);
  });
});

describe("autoCollapseAllowed", () => {
  it("never folds on a phone, whatever the settings say", () => {
    expect(autoCollapseAllowed({ enabled: true, autoCollapse: true, nativeClient: true })).toBe(false);
  });

  it("keeps the desktop behaviour when the plugin is enabled", () => {
    expect(autoCollapseAllowed({ enabled: true, autoCollapse: true, nativeClient: false })).toBe(true);
  });

  it("honours both switches", () => {
    expect(autoCollapseAllowed({ enabled: false, autoCollapse: true, nativeClient: false })).toBe(false);
    expect(autoCollapseAllowed({ enabled: true, autoCollapse: false, nativeClient: false })).toBe(false);
  });
});
