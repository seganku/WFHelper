import { derived } from "svelte/store";

import { deTextureUrl } from "../../config/shared/deTextureUrl.js";
import { itemDb } from "../stores/data.js";
import type { ItemDbEntry } from "../types/inventory.js";

const WIKI_FILE_PATH_BASE = "https://wiki.warframe.com/w/Special:FilePath/";

export interface WikiImageFallbacks {
  byUrl: Map<string, string>;
  byName: Map<string, string>;
}

/** Mirror URL -> DE's own copy of the texture, for icons the mirror has not caught up on. */
export function buildDeImageFallbacks(db: Record<string, ItemDbEntry>): Map<string, string> {
  const fallbacks = new Map<string, string>();
  for (const entry of Object.values(db)) {
    if (!entry.imageUrl || !entry.deTexture || fallbacks.has(entry.imageUrl)) continue;
    fallbacks.set(entry.imageUrl, deTextureUrl(entry.deTexture));
  }
  return fallbacks;
}

/** Direct Warframe Wiki Special:FilePath card/arcane image URL for Mods & Arcanes. */
export function wikiModArtFallbackUrl(
  entry: Pick<ItemDbEntry, "name" | "category">,
): string | null {
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  if (!name) return null;
  const stem = name.replace(/\s+/g, "");
  if (entry.category === "Mod" || entry.category === "Mods") {
    return `${WIKI_FILE_PATH_BASE}${encodeURIComponent(`${stem}Mod.png`)}`;
  }
  if (entry.category === "Arcane" || entry.category === "Arcanes") {
    return `${WIKI_FILE_PATH_BASE}${encodeURIComponent(`${stem}.png`)}`;
  }
  return null;
}

/** Builds Wiki fallback lookups by mirror URL and by lowercased English name. */
export function buildWikiImageFallbacks(db: Record<string, ItemDbEntry>): WikiImageFallbacks {
  const byUrl = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const entry of Object.values(db)) {
    const wikiUrl = wikiModArtFallbackUrl(entry);
    if (!wikiUrl) continue;
    if (entry.imageUrl && !byUrl.has(entry.imageUrl)) {
      byUrl.set(entry.imageUrl, wikiUrl);
    }
    const nameKey = typeof entry.name === "string" ? entry.name.trim().toLowerCase() : "";
    if (nameKey && !byName.has(nameKey)) {
      byName.set(nameKey, wikiUrl);
    }
  }
  return { byUrl, byName };
}

export const deImageFallbacks = derived(itemDb, buildDeImageFallbacks);
export const wikiImageFallbacks = derived(itemDb, buildWikiImageFallbacks);
