import { describe, expect, it } from "vitest";
import { resolveInspectorTab } from "../../../../src/lib/inventory/inspectorTab.js";

describe("resolveInspectorTab", () => {
  it("keeps listings when preferred and slug is available", () => {
    expect(resolveInspectorTab("listings", { hasSlug: true, hasEquippedOn: false })).toBe(
      "listings",
    );
    expect(resolveInspectorTab("listings", { hasSlug: true, hasEquippedOn: true })).toBe(
      "listings",
    );
  });

  it("falls back from listings to details when there is no slug", () => {
    expect(resolveInspectorTab("listings", { hasSlug: false, hasEquippedOn: false })).toBe(
      "details",
    );
    expect(resolveInspectorTab("listings", { hasSlug: false, hasEquippedOn: true })).toBe(
      "details",
    );
  });

  it("keeps details regardless of slug or equipped state", () => {
    expect(resolveInspectorTab("details", { hasSlug: true, hasEquippedOn: true })).toBe("details");
    expect(resolveInspectorTab("details", { hasSlug: true, hasEquippedOn: false })).toBe("details");
    expect(resolveInspectorTab("details", { hasSlug: false, hasEquippedOn: true })).toBe("details");
    expect(resolveInspectorTab("details", { hasSlug: false, hasEquippedOn: false })).toBe(
      "details",
    );
  });

  it("keeps equipped when available and falls back to listings or details otherwise", () => {
    expect(resolveInspectorTab("equipped", { hasSlug: true, hasEquippedOn: true })).toBe(
      "equipped",
    );
    expect(resolveInspectorTab("equipped", { hasSlug: false, hasEquippedOn: true })).toBe(
      "equipped",
    );
    expect(resolveInspectorTab("equipped", { hasSlug: true, hasEquippedOn: false })).toBe(
      "listings",
    );
    expect(resolveInspectorTab("equipped", { hasSlug: false, hasEquippedOn: false })).toBe(
      "details",
    );
  });
});
