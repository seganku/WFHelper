import type { ItemDbEntry, RawInventoryEntry } from "../../types/inventory.js";
import { entryInstanceId } from "./entryNormalization.js";
import { PET_COLLECTION_KEY, resolveItem, resolveModularBuild } from "./itemClassification.js";
import { normalizeRank } from "./rankExtraction.js";

type GearKind = "warframes" | "weapons" | "companions" | "other";

const GEAR_KINDS: readonly GearKind[] = ["warframes", "weapons", "companions", "other"];

const KIND_BY_COLLECTION: Readonly<Record<string, GearKind>> = {
  Suits: "warframes",
  SpaceSuits: "warframes",
  MechSuits: "warframes",
  LongGuns: "weapons",
  Pistols: "weapons",
  Melee: "weapons",
  SpaceGuns: "weapons",
  SpaceMelee: "weapons",
  OperatorAmps: "weapons",
  DrifterMelee: "weapons",
  DataKnives: "weapons",
  Sentinels: "companions",
  SentinelWeapons: "companions",
  MoaPets: "companions",
  [PET_COLLECTION_KEY]: "companions",
};

export interface GearUse {
  collection: string;
  entry: RawInventoryEntry;
  rank: number;
  configs: number[];
}

interface EquippedOnRow {
  name: string;
  displayName?: string;
  configs: string;
}

interface EquippedOnGroup {
  kind: GearKind;
  rows: EquippedOnRow[];
}

function upgradeRefs(config: unknown): string[] {
  if (!config || typeof config !== "object") return [];
  const { Upgrades, PvpUpgrades } = config as Record<string, unknown>;
  return [Upgrades, PvpUpgrades]
    .flatMap((refs) => (Array.isArray(refs) ? refs : []))
    .filter((ref): ref is string => typeof ref === "string" && ref !== "");
}

/** Mod or arcane uniqueName -> the gear holding it. Configs name a ranked copy by
 *  its ItemId and an unranked one by its uniqueName. */
export function indexEquippedOn(data: unknown): Map<string, GearUse[]> {
  const index = new Map<string, GearUse[]>();
  if (!data || typeof data !== "object") return index;
  const collections = data as Record<string, unknown>;

  const copyById = new Map<string, { type: string; rank: number }>();
  const upgrades = Array.isArray(collections.Upgrades) ? collections.Upgrades : [];
  for (const upgrade of upgrades as RawInventoryEntry[]) {
    const id = upgrade ? entryInstanceId(upgrade) : null;
    if (!id || !upgrade.ItemType) continue;
    const { rank } = normalizeRank(upgrade, "mods", {});
    copyById.set(id, { type: upgrade.ItemType, rank });
  }

  for (const [collection, rows] of Object.entries(collections)) {
    if (!Array.isArray(rows)) continue;
    for (const entry of rows as Array<RawInventoryEntry | null>) {
      const configs = (entry as Record<string, unknown> | null)?.Configs;
      if (!entry?.ItemType || !Array.isArray(configs)) continue;
      configs.forEach((config, slot) => {
        for (const ref of upgradeRefs(config)) {
          const copy = ref.startsWith("/") ? { type: ref, rank: 0 } : copyById.get(ref);
          if (!copy) continue;
          const uses = index.get(copy.type) ?? [];
          index.set(copy.type, uses);
          const use = uses.find((known) => known.entry === entry && known.rank === copy.rank);
          if (!use) uses.push({ collection, entry, rank: copy.rank, configs: [slot] });
          else if (!use.configs.includes(slot)) use.configs.push(slot);
        }
      });
    }
  }
  return index;
}

export function usesAtRank(uses: readonly GearUse[], rank: number | null): GearUse[] {
  if (rank !== null) return uses.filter((use) => use.rank === rank);
  const byGear = new Map<RawInventoryEntry, GearUse>();
  for (const use of uses) {
    const known = byGear.get(use.entry);
    const configs = [...new Set([...(known?.configs ?? []), ...use.configs])].sort((a, b) => a - b);
    byGear.set(use.entry, { ...use, configs });
  }
  return [...byGear.values()];
}

export function describeEquippedOn(
  uses: readonly GearUse[],
  itemDb: Record<string, ItemDbEntry>,
): EquippedOnGroup[] {
  const groups = new Map<GearKind, EquippedOnRow[]>(GEAR_KINDS.map((kind) => [kind, []]));
  for (const { collection, entry, configs } of uses) {
    const type = entry.ItemType ?? "";
    const { name, displayName } =
      resolveModularBuild(collection, entry, type, itemDb) ?? resolveItem(type, itemDb);
    groups.get(KIND_BY_COLLECTION[collection] ?? "other")?.push({
      name,
      ...(displayName ? { displayName } : {}),
      configs: configs.map((slot) => String.fromCharCode(65 + slot)).join(", "),
    });
  }
  const label = (row: EquippedOnRow) => row.displayName || row.name;
  return [...groups]
    .filter(([, rows]) => rows.length > 0)
    .map(([kind, rows]) => ({
      kind,
      rows: rows.sort((a, b) => label(a).localeCompare(label(b))),
    }));
}
