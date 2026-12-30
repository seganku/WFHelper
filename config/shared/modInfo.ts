/** Collection facts for one mod, built in main from its @wfcd/items row. */
export interface ModInfo {
  rarity?: string;
  polarity?: string;
  /** Last path segment of the set's uniqueName, e.g. "Synth". */
  set?: string;
  /** WFCD compatName, e.g. "WARFRAME", "AURA", "Rifle". */
  compat?: string;
  augment?: true;
  /** Fusion limit. Not named maxRank: rank extraction finds that key anywhere in a db entry. */
  rankCap?: number;
  /**
   * Sorted tags: drop kinds (`enemy`, `mission`, `bounty`, `syndicate`, `relic`, `other`), `place:<Planet>`
   * and `<kind>@<Planet>` for each drop that has both.
   */
  sources: string[];
}

export const MOD_SOURCE_KINDS = [
  "enemy",
  "mission",
  "bounty",
  "syndicate",
  "relic",
  "other",
] as const;
export type ModSourceKind = (typeof MOD_SOURCE_KINDS)[number];

export const PLACE_TAG_PREFIX = "place:";

/** Tag of a drop of one kind on one planet, so "Bounty" + "Lua" needs a Lua bounty. */
export function pairedSourceTag(kind: string, place: string): string {
  return `${kind}@${place}`;
}

/** The renderer receives at least this many drops per mod; see rendererModDrops. */
export const RENDERER_DROP_LIMIT = 20;

// Fields are unknown: rows come from a cached feed file and are checked before use.
interface ModRow {
  category?: unknown;
  name?: unknown;
  type?: unknown;
  rarity?: unknown;
  polarity?: unknown;
  modSet?: unknown;
  compatName?: unknown;
  isAugment?: unknown;
  fusionLimit?: unknown;
  excludeFromCodex?: unknown;
  drops?: unknown;
}

// Not collectable cards: focus nodes, riven placeholders, set-bonus rows.
const NON_COLLECTION_TYPE = /^(Focus Way|Mod Set Mod)$|Riven Mod$/;

// Not enemies: "Derelict Vault", "Sorties", "Rare Orokin Storage Container", "... Rewards".
const NON_ENEMY_LOCATION =
  /\b(?:Vaults?|Cache|Sorties?|Events?|Rewards?|Hoard)\b|Storage Container/i;

// Named missions without a "Planet/Node" prefix: "Fomorian Sabotage" is a mission, not an enemy.
const NAMED_MISSION_LOCATION = /^Fomorian Sabotage\b/;

/** Kind and place of one drop location string from @wfcd/items. */
export function classifyDropLocation(location: string): { kind: ModSourceKind; place?: string } {
  const slash = location.indexOf("/");
  // "Dark Refractory, Deimos/..." is a Deimos tileset: file it under the planet.
  const prefix = slash > 0 ? location.slice(0, slash) : "";
  let place = prefix ? prefix.slice(prefix.lastIndexOf(",") + 1).trim() || undefined : undefined;
  // Only the words say "bounty" for slashless text: "Kuva Lich Agor Rok (Level 70 - 79)" is an
  // enemy. Behind a slash a level range is an open-world job: "Venus/Orb Vallis (Level 40 - 60
  // PROFIT-TAKER - PHASE 1)", "Earth/Cetus (Level 15 - 25 Plague Star)".
  if (/Bounty|Isolation Vault/.test(location) || (place && /\(Level \d+ - \d+/.test(location))) {
    // "Höllvania (Level  115 - 120 WF1999 Bounty), Rotation C" has no slash: the place leads the text.
    const paren = location.indexOf(" (");
    if (!place && slash < 0 && paren > 0) place = location.slice(0, paren).trim() || undefined;
    return place ? { kind: "bounty", place } : { kind: "bounty" };
  }
  if (place) return { kind: "mission", place };
  if (NAMED_MISSION_LOCATION.test(location)) return { kind: "mission" };
  // "Arbitrations, Rotation A", "Nightmare Mode Rewards, Rotation B"
  if (/,\s*Rotation [A-Z]$/.test(location)) return { kind: "mission" };
  // "Steel Meridian, General", "Conclave, Mistral", "Ventkids, Glinty"
  if (location.includes(", ")) return { kind: "syndicate" };
  // "Requiem III Relic", "Requiem III Relic (Radiant)"
  if (/ Relic\b/.test(location)) return { kind: "relic" };
  if (NON_ENEMY_LOCATION.test(location)) return { kind: "other" };
  return { kind: "enemy" };
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a drop's type names this card. A drop typed as another card ("Amalgam Furax Body
 * Count", "Fass Canticle") is not this mod's; a syndicate augment's reward is typed
 * "<name> (<compatName>)", e.g. "Abating Link (Trinity)". Untyped drops count as the card's.
 */
export function isOwnDrop(rowName: unknown, dropType: unknown): boolean {
  const own = typeof rowName === "string" ? rowName.trim().toLowerCase() : "";
  const type = typeof dropType === "string" ? dropType.trim().toLowerCase() : "";
  if (!own || !type) return true;
  return type === own || (type.startsWith(`${own} (`) && type.endsWith(")"));
}

type RowDrop = Record<string, unknown> & { location: string };

/** Every drop of the row that has a location and is typed as this card, in feed order. */
export function ownDrops<D extends object = Record<string, unknown>>(row: {
  name?: unknown;
  drops?: unknown;
}): D[] {
  if (!Array.isArray(row.drops)) return [];
  const own: RowDrop[] = [];
  for (const drop of row.drops as unknown[]) {
    if (!isRecord(drop) || !text(drop.location)) continue;
    if (!isOwnDrop(row.name, drop.type)) continue;
    own.push(drop as RowDrop);
  }
  return own as unknown as D[];
}

/** Every tag one drop location earns: its kind, its planet, and the two paired. */
function dropTags(location: string): string[] {
  const { kind, place } = classifyDropLocation(location);
  return place ? [kind, `${PLACE_TAG_PREFIX}${place}`, pairedSourceTag(kind, place)] : [kind];
}

function dropChance(drop: Record<string, unknown>): number {
  return typeof drop.chance === "number" && Number.isFinite(drop.chance) ? drop.chance : 0;
}

function sourceTags(own: RowDrop[]): string[] {
  const tags = new Set<string>();
  for (const drop of own) for (const tag of dropTags(drop.location)) tags.add(tag);
  return [...tags].sort();
}

/**
 * The drops the renderer receives for a mod: for every source tag, the best-chance drop that
 * carries it, then the remaining own drops by chance until RENDERER_DROP_LIMIT. Coverage may
 * push the list past the limit; it never includes another card's drops.
 */
export function rendererModDrops<D extends object = Record<string, unknown>>(row: {
  name?: unknown;
  drops?: unknown;
}): D[] {
  // Feed order breaks chance ties, so the choice is stable.
  const ranked = (ownDrops(row) as RowDrop[])
    .map((drop, index) => ({ drop, index, tags: dropTags(drop.location) }))
    .sort((a, b) => dropChance(b.drop) - dropChance(a.drop) || a.index - b.index);
  const picked = new Set<number>();
  const covered = new Set<string>();
  for (const candidate of ranked) {
    // The first drop met for a tag is its best one; later drops add nothing for covered tags.
    if (candidate.tags.every((tag) => covered.has(tag))) continue;
    picked.add(candidate.index);
    for (const tag of candidate.tags) covered.add(tag);
  }
  for (const candidate of ranked) {
    if (picked.size >= RENDERER_DROP_LIMIT) break;
    picked.add(candidate.index);
  }
  return ranked.filter((c) => picked.has(c.index)).map((c) => c.drop as unknown as D);
}

export function isCollectionEntry(row: ModRow): boolean {
  const type = text(row.type);
  return row.excludeFromCodex !== true && !(type && NON_COLLECTION_TYPE.test(type));
}

export function buildModInfo(row: ModRow): ModInfo | undefined {
  if (row.category !== "Mods" || !isCollectionEntry(row)) return undefined;

  const set = text(row.modSet)
    ?.split("/")
    .pop()
    ?.replace(/SetMod$/, "");
  const rarity = text(row.rarity);
  const polarity = text(row.polarity);
  const compat = text(row.compatName);
  const rankCap =
    typeof row.fusionLimit === "number" && Number.isFinite(row.fusionLimit) && row.fusionLimit > 0
      ? row.fusionLimit
      : undefined;
  return {
    ...(rarity ? { rarity } : {}),
    ...(polarity ? { polarity } : {}),
    ...(set ? { set } : {}),
    ...(compat ? { compat } : {}),
    ...(row.isAugment === true ? { augment: true as const } : {}),
    ...(rankCap ? { rankCap } : {}),
    sources: sourceTags(ownDrops(row) as RowDrop[]),
  };
}

/**
 * Extracts and sanitizes the max-rank effect lines from a WFCD `levelStats` array.
 * Returns undefined when no non-empty stat strings exist.
 */
export function extractMaxRankStats(levelStats: unknown): string[] | undefined {
  if (!Array.isArray(levelStats) || levelStats.length === 0) return undefined;
  for (let i = levelStats.length - 1; i >= 0; i--) {
    const entry = levelStats[i];
    if (!isRecord(entry) || !Array.isArray(entry.stats)) continue;
    const cleaned: string[] = [];
    const seen = new Set<string>();
    for (const raw of entry.stats) {
      if (typeof raw !== "string") continue;
      const lines = raw
        .replace(/<LINE_SEPARATOR>/g, "\n")
        .replace(/\\r\\n|\\n|\\r/g, "\n")
        .replace(/\r\n?/g, "\n")
        .replace(/<\/?[A-Z0-9_]+>/g, "")
        .split("\n");
      for (const line of lines) {
        const normalized = line.replace(/\s+/g, " ").trim();
        if (normalized && !seen.has(normalized)) {
          seen.add(normalized);
          cleaned.push(normalized);
        }
      }
    }
    if (cleaned.length > 0) return cleaned;
  }
  return undefined;
}
