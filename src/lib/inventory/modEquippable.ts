import type { ItemDbEntry } from "../../types/inventory.js";

const NORMALIZED_TOKENS: Readonly<Record<string, string>> = {
  WARFRAME: "Warframe",
  AURA: "Aura",
  PRIMARY: "Primary",
  SECONDARY: "Secondary",
  MELEE: "Melee",
  SHOTGUN: "Shotgun",
  COMPANION: "Companion",
  ROBOTIC: "Robotic",
  BEAST: "Beast",
  PREDASITE: "Predasite",
  VULPAPHYLA: "Vulpaphyla",
  ARCHWING: "Archwing",
  ARCHGUN: "Archgun",
  ARCHMELEE: "Archmelee",
  PARAZON: "Parazon",
  NECRAMECH: "Necramech",
  "K-DRIVE": "K-Drive",
  PLEXUS: "Plexus",
};

const STANDALONE_COMPAT_SLOTS = new Set([
  "Parazon",
  "Melee",
  "Archwing",
  "Archgun",
  "Archmelee",
  "Necramech",
  "K-Drive",
  "Companion",
  "Robotic",
  "Beast",
  "Sentinel",
  "Kavat",
  "Kubrow",
  "Moa",
  "Hound",
  "Predasite",
  "Vulpaphyla",
]);

function normalizeToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return NORMALIZED_TOKENS[trimmed.toUpperCase()] ?? trimmed;
}

/**
 * Formats where a mod can be equipped from its WFCD `type` and `compatName`
 * (or PEP fallback `compatName`).
 */
export function formatModEquippable(
  entry: Pick<ItemDbEntry, "type" | "mod" | "compatName"> | null | undefined,
): string | null {
  if (!entry) return null;
  const rawType = (entry.type || "").trim().replace(/\s+Mod$/i, "");
  const baseType = normalizeToken(rawType);
  const compat = normalizeToken(entry.mod?.compat || entry.compatName || "");

  if (baseType === "Stance") {
    return compat ? `Melee · Stance · ${compat}` : "Melee · Stance";
  }
  if (baseType === "Aura" || compat === "Aura") {
    return "Warframe · Aura";
  }
  if (
    compat &&
    STANDALONE_COMPAT_SLOTS.has(compat) &&
    baseType &&
    baseType.toLowerCase() !== compat.toLowerCase()
  ) {
    return compat;
  }
  if (baseType && compat) {
    if (baseType.toLowerCase() === compat.toLowerCase()) return compat;
    return `${baseType} · ${compat}`;
  }
  return compat || baseType || null;
}
