import { RELIC_QUALITY_MODES, type RelicQuality } from "./relicPlannerView";

interface RelicSearchReward {
  name?: string | null;
  uniqueName?: string | null;
  urlName?: string | null;
}

interface RelicSearchQuality<R extends RelicSearchReward = RelicSearchReward> {
  uniqueName?: string | null;
  rewards?: readonly R[];
}

interface RelicSearchGroup<R extends RelicSearchReward = RelicSearchReward> {
  name?: string | null;
  tier?: string | null;
  code?: string | null;
  qualities?: Readonly<Partial<Record<string, RelicSearchQuality<R> | undefined>>>;
}

interface RelicSearchOptions {
  /** Localised quality labels so "Strahlend" splits out like "Radiant" does. */
  qualityLabels?: Partial<Record<RelicQuality, string>>;
  /** Owned copies per quality for this group; `undefined` means no inventory, so
   *  quality words are ignored rather than hiding everything. */
  ownedCounts?: Partial<Record<RelicQuality, number>> | null | undefined;
}

// Unicode letters, not [a-z]: an ASCII-only class tokenizes a Chinese quality
// label to nothing, and the refinement filter then keeps every group.
function normalizeRelicSearchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function compactRelicSearchText(value: string): string {
  return normalizeRelicSearchText(value).replace(/\s+/g, "");
}

function tokenizeRelicSearchText(value: string): string[] {
  const normalized = normalizeRelicSearchText(value);
  if (!normalized) return [];
  return normalized.split(/\s+/).filter(Boolean);
}

function stripPrimeBlueprintWords(value: string): string {
  const normalized = normalizeRelicSearchText(value);
  if (!normalized) return "";
  return normalized
    .replace(/\b(prime|blueprint)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function addNormalizedTerms(terms: Set<string>, value: string | null | undefined): void {
  if (!value || typeof value !== "string") return;

  const normalized = normalizeRelicSearchText(value);
  if (!normalized) return;
  terms.add(normalized);

  const stripped = stripPrimeBlueprintWords(value);
  if (stripped) terms.add(stripped);
}

function collectRewardSearchTerms(reward: RelicSearchReward): string[] {
  const terms = new Set<string>();
  addNormalizedTerms(terms, reward.name);
  if (reward.urlName) {
    addNormalizedTerms(terms, reward.urlName.replace(/_/g, " "));
  }
  return [...terms];
}

function collectRelicSearchTerms(group: RelicSearchGroup): string[] {
  const terms = new Set<string>();

  addNormalizedTerms(terms, group.name);
  addNormalizedTerms(terms, `${group.tier ?? ""} ${group.code ?? ""}`);

  for (const qualityData of Object.values(group.qualities || {})) {
    if (!qualityData) continue;
    for (const reward of qualityData.rewards || []) {
      for (const term of collectRewardSearchTerms(reward)) {
        terms.add(term);
      }
    }
  }

  return [...terms];
}

function termsMatchQuery(
  terms: readonly string[],
  normalizedQuery: string,
  compactQuery: string,
  queryTokens: readonly string[],
): boolean {
  for (const term of terms) {
    if (term.includes(normalizedQuery)) return true;
    if (compactQuery && compactRelicSearchText(term).includes(compactQuery)) return true;

    if (queryTokens.length > 1) {
      const termTokenSet = new Set(tokenizeRelicSearchText(term));
      if (queryTokens.every((token) => termTokenSet.has(token))) {
        return true;
      }
    }
  }
  return false;
}

/** Canonical key identifying a distinct relic reward across relics and qualities. */
export function relicSearchRewardKey(reward: RelicSearchReward): string {
  if (typeof reward.urlName === "string" && reward.urlName.trim()) {
    return normalizeRelicSearchText(reward.urlName.replace(/_/g, " "));
  }
  if (typeof reward.name === "string" && reward.name.trim()) {
    return normalizeRelicSearchText(reward.name);
  }
  return "";
}

/** Returns the single reward key matched by `query` across `groups`, or `null`
 *  when the query is empty, matches only relic names, or matches multiple items. */
export function resolveUniqueRelicRewardSearchKey(
  groups: Iterable<RelicSearchGroup>,
  query: string,
  qualityLabels?: Partial<Record<RelicQuality, string>>,
): string | null {
  const split = splitQualityTokens(query, qualityLabels);
  const effectiveQuery = split.qualities.length > 0 ? split.rest : query;
  const normalizedQuery = normalizeRelicSearchText(effectiveQuery);
  if (!normalizedQuery) return null;

  const compactQuery = compactRelicSearchText(effectiveQuery);
  const queryTokens = tokenizeRelicSearchText(effectiveQuery);
  const seenKeys = new Set<string>();
  const exactMatches = new Set<string>();
  const prefixMatches = new Set<string>();
  const substringMatches = new Set<string>();

  for (const group of groups) {
    for (const qualityData of Object.values(group.qualities || {})) {
      for (const reward of qualityData?.rewards || []) {
        const key = relicSearchRewardKey(reward);
        if (!key || seenKeys.has(key)) continue;
        seenKeys.add(key);

        const terms = collectRewardSearchTerms(reward);
        if (
          terms.some(
            (term) =>
              term === normalizedQuery ||
              (compactQuery.length > 0 && compactRelicSearchText(term) === compactQuery),
          )
        ) {
          exactMatches.add(key);
        } else if (
          terms.some(
            (term) =>
              term.startsWith(normalizedQuery) ||
              (compactQuery.length > 0 && compactRelicSearchText(term).startsWith(compactQuery)),
          )
        ) {
          prefixMatches.add(key);
        } else if (termsMatchQuery(terms, normalizedQuery, compactQuery, queryTokens)) {
          substringMatches.add(key);
        }
      }
    }
  }

  if (exactMatches.size === 1) return [...exactMatches][0];
  if (exactMatches.size > 1) return null;
  if (prefixMatches.size === 1) return [...prefixMatches][0];
  if (prefixMatches.size > 1) return null;
  if (substringMatches.size === 1) return [...substringMatches][0];
  return null;
}

/** Pulls refinement words ("radiant", or the localised label) out of a query so
 *  they act as a filter instead of a text term no relic would ever match. */
function splitQualityTokens(
  query: string,
  labels: Partial<Record<RelicQuality, string>> | undefined,
): { qualities: RelicQuality[]; rest: string } {
  let tokens = tokenizeRelicSearchText(query);
  const qualities: RelicQuality[] = [];
  for (const quality of RELIC_QUALITY_MODES) {
    const variants = [quality, labels?.[quality] ?? ""]
      .map((label) => tokenizeRelicSearchText(label))
      .filter((variant) => variant.length > 0);
    for (const variant of variants) {
      const at = tokens.findIndex((_, i) => variant.every((word, j) => tokens[i + j] === word));
      if (at < 0) continue;
      tokens = [...tokens.slice(0, at), ...tokens.slice(at + variant.length)];
      if (!qualities.includes(quality)) qualities.push(quality);
    }
  }
  return { qualities, rest: tokens.join(" ") };
}

export function relicGroupMatchesSearch(
  group: RelicSearchGroup,
  query: string,
  options?: RelicSearchOptions,
): boolean {
  const split = splitQualityTokens(query, options?.qualityLabels);
  if (split.qualities.length > 0 && options && options.ownedCounts !== undefined) {
    const owned = options.ownedCounts;
    if (!split.qualities.some((quality) => (owned?.[quality] ?? 0) > 0)) return false;
  }
  const effectiveQuery = split.qualities.length > 0 ? split.rest : query;

  const normalizedQuery = normalizeRelicSearchText(effectiveQuery);
  if (!normalizedQuery) return true;

  const compactQuery = compactRelicSearchText(effectiveQuery);
  const queryTokens = tokenizeRelicSearchText(effectiveQuery);
  const terms = collectRelicSearchTerms(group);
  return termsMatchQuery(terms, normalizedQuery, compactQuery, queryTokens);
}

export function relicGroupHasMatchingReward<R extends RelicSearchReward>(
  group: RelicSearchGroup<R>,
  predicate: (reward: R) => boolean,
): boolean {
  const seen = new Set<string>();
  for (const qualityData of Object.values(group.qualities || {})) {
    for (const reward of qualityData?.rewards || []) {
      // Slug first: one uniqueName can repeat across a group's rewards.
      const key = reward.urlName || reward.uniqueName || reward.name || "";
      if (seen.has(key)) continue;
      seen.add(key);
      if (predicate(reward)) return true;
    }
  }
  return false;
}

export function buildRelicSearchKeywordIndex(
  relicDb: { groups?: Readonly<Record<string, RelicSearchGroup>> } | null | undefined,
): Record<string, string[]> {
  const index: Record<string, string[]> = {};
  if (!relicDb) return index;

  for (const group of Object.values(relicDb.groups || {})) {
    const terms = collectRelicSearchTerms(group);
    if (terms.length === 0) continue;

    for (const qualityData of Object.values(group.qualities || {})) {
      const uniqueName = qualityData?.uniqueName;
      if (!uniqueName) continue;

      const merged = new Set<string>(index[uniqueName] || []);
      for (const term of terms) merged.add(term);
      index[uniqueName] = [...merged];
    }
  }

  return index;
}
