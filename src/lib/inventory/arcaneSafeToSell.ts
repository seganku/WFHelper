export interface ArcaneSafeToSellItem {
  internalName: string;
  uniqueName?: string;
  rank: number;
  amount?: number | null;
  currentlyOwned?: boolean;
  equipped?: boolean;
  equippedCount?: number;
  equippedIn?: string[];
  equippedSummary?: string | null;
}

/** Strips any ranked-instance suffix (`#r<rank>m<max>`) so all ranks of an arcane share one key. */
export function arcaneBaseKey(
  item: Pick<ArcaneSafeToSellItem, "internalName" | "uniqueName">,
): string {
  return item.uniqueName || item.internalName.replace(/#r\d+m\d+$/, "");
}

/**
 * Keeps only owned arcane duplicates whose base arcane has a Rank 5 copy in the inventory.
 * Rank 0–4 rows are kept as-is; Rank 5 rows exclude all equipped copies (and always keep
 * at least one Rank 5 copy) so only spare unequipped Rank 5s remain.
 */
export function filterSafeToSellArcanes<T extends ArcaneSafeToSellItem>(
  items: readonly T[],
  allArcanes: readonly ArcaneSafeToSellItem[],
): T[] {
  const hasRank5 = new Set<string>();
  for (const entry of allArcanes) {
    if ((entry.amount ?? 0) > 0 && entry.currentlyOwned !== false && entry.rank >= 5) {
      hasRank5.add(arcaneBaseKey(entry));
    }
  }

  const result: T[] = [];
  for (const item of items) {
    const total = item.amount ?? 0;
    if (total <= 0 || item.currentlyOwned === false) continue;
    if (!hasRank5.has(arcaneBaseKey(item))) continue;

    if (item.rank < 5) {
      result.push(item);
      continue;
    }

    const equipped = item.equippedCount ?? (item.equipped ? 1 : 0);
    const kept = Math.max(1, equipped);
    const sellable = total - kept;
    if (sellable <= 0) continue;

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
