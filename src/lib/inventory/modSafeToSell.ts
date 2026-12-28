import type { SafetyVerdict } from "./safetyRules.js";

export interface ModSafeToSellItem {
  internalName: string;
  uniqueName?: string;
  rank: number;
  amount?: number | null;
  currentlyOwned?: boolean;
  tradable?: boolean;
  equipped?: boolean;
  equippedCount?: number;
  equippedIn?: string[];
  equippedSummary?: string | null;
}

/** Strips any ranked-instance suffix (`#r<rank>m<max>`) so all ranks of a mod share one key. */
export function modBaseKey(item: Pick<ModSafeToSellItem, "internalName" | "uniqueName">): string {
  return item.uniqueName || item.internalName.replace(/#r\d+m\d+$/, "");
}

/**
 * Keeps only owned, tradable mod duplicates safe to sell:
 * - Hides untradable mods, unowned/`#missing` rows, single-copy mods, and locked mods.
 * - For leveled ranks (`rank > 0`, including intentionally half-ranked mods), keeps
 *   `max(1, equippedCount)` so equipped copies and at least one copy at that rank stay hidden,
 *   while any extra unequipped copies at the same rank remain sellable (Option A).
 * - For Rank 0 rows: if a higher-ranked copy exists, only equipped Rank 0 copies are held back;
 *   if only Rank 0 copies exist, keeps `max(1, equippedCount)`.
 * - If a safety verdict is provided, clamps the sellable stack to `verdict.safe`.
 */
export function filterSafeToSellMods<T extends ModSafeToSellItem>(
  items: readonly T[],
  allMods: readonly ModSafeToSellItem[],
  getVerdict?: (item: T) => SafetyVerdict | null,
): T[] {
  const totalByBase = new Map<string, number>();
  const maxRankByBase = new Map<string, number>();

  for (const entry of allMods) {
    const count = entry.amount ?? 0;
    if (count <= 0 || entry.currentlyOwned === false) continue;
    const base = modBaseKey(entry);
    totalByBase.set(base, (totalByBase.get(base) ?? 0) + count);
    const prevMax = maxRankByBase.get(base) ?? -1;
    if (entry.rank > prevMax) {
      maxRankByBase.set(base, entry.rank);
    }
  }

  const result: T[] = [];
  for (const item of items) {
    const total = item.amount ?? 0;
    if (total <= 0 || item.currentlyOwned === false) continue;
    if (item.tradable === false) continue;

    const base = modBaseKey(item);
    if ((totalByBase.get(base) ?? 0) <= 1) continue;

    const verdict = getVerdict?.(item) ?? null;
    if (verdict?.reservations.some((r) => r.rule === "lock")) continue;

    const equipped = item.equippedCount ?? (item.equipped ? 1 : 0);
    const maxRank = maxRankByBase.get(base) ?? item.rank;
    const kept = item.rank > 0 || maxRank === 0 ? Math.max(1, equipped) : equipped;

    let sellable = total - kept;
    if (verdict != null) {
      sellable = Math.min(sellable, verdict.safe);
    }
    if (sellable <= 0) continue;

    if (sellable === total && equipped === 0) {
      result.push(item);
      continue;
    }

    const copy: T = {
      ...item,
      amount: sellable,
      equipped: false,
      equippedCount: 0,
      equippedIn: undefined,
    };
    if ("equippedSummary" in item) {
      copy.equippedSummary = null;
    }
    result.push(copy);
  }

  return result;
}
