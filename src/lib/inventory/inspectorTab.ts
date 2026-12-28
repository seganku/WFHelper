export type InspectorTab = "listings" | "details" | "equipped";

export function resolveInspectorTab(
  preferred: InspectorTab,
  opts: { hasSlug: boolean; hasEquippedOn: boolean },
): InspectorTab {
  if (preferred === "equipped") {
    if (opts.hasEquippedOn) return "equipped";
    return opts.hasSlug ? "listings" : "details";
  }
  if (preferred === "listings") {
    return opts.hasSlug ? "listings" : "details";
  }
  return "details";
}
