import { describe, expect, it } from "vitest";

import {
  filterSafeToSellMods,
  modBaseKey,
  type ModSafeToSellItem,
} from "../../../../src/lib/inventory/modSafeToSell.js";
import type { SafetyVerdict } from "../../../../src/lib/inventory/safetyRules.js";

function makeMod(
  overrides: Partial<ModSafeToSellItem> & Pick<ModSafeToSellItem, "internalName" | "rank">,
): ModSafeToSellItem {
  return {
    amount: 1,
    currentlyOwned: true,
    tradable: true,
    equipped: false,
    ...overrides,
  };
}

function makeVerdict(total: number, safe: number, locked = false): SafetyVerdict {
  return {
    total,
    reserved: total - safe,
    safe,
    reservations: locked
      ? [
          {
            rule: "lock",
            quantity: total,
            binding: true,
            reasonKey: "inventory.safety.reason.locked",
          },
        ]
      : [],
  };
}

describe("modBaseKey", () => {
  it("strips ranked instance suffixes and prefers uniqueName", () => {
    expect(modBaseKey({ internalName: "/Lotus/Upgrades/Mods/Rifle/Serration#r10m10" })).toBe(
      "/Lotus/Upgrades/Mods/Rifle/Serration",
    );
    expect(
      modBaseKey({
        internalName: "Serration#r0m10",
        uniqueName: "/Lotus/Upgrades/Mods/Rifle/Serration",
      }),
    ).toBe("/Lotus/Upgrades/Mods/Rifle/Serration");
  });
});

describe("filterSafeToSellMods", () => {
  const SERRATION = "/Lotus/Upgrades/Mods/Rifle/Serration";
  const FLEETING = "/Lotus/Upgrades/Mods/Warframe/FleetingExpertise";
  const PRIMED_SF = "/Lotus/Upgrades/Mods/Warframe/PrimedSureFooted";

  it("hides single-copy mods", () => {
    const items = [makeMod({ internalName: `${SERRATION}#r0m10`, rank: 0, amount: 1 })];
    expect(filterSafeToSellMods(items, items)).toEqual([]);
  });

  it("hides untradable mods even when duplicated", () => {
    const items = [
      makeMod({ internalName: `${PRIMED_SF}#r10m10`, rank: 10, amount: 1, tradable: false }),
      makeMod({ internalName: `${PRIMED_SF}#r0m10`, rank: 0, amount: 3, tradable: false }),
    ];
    expect(filterSafeToSellMods(items, items)).toEqual([]);
  });

  it("hides unowned / #missing rows", () => {
    const items = [
      makeMod({ internalName: `${SERRATION}#r10m10`, rank: 10, amount: 1 }),
      makeMod({
        internalName: `${SERRATION}#missing`,
        uniqueName: SERRATION,
        rank: 0,
        amount: 2,
        currentlyOwned: false,
      }),
    ];
    expect(filterSafeToSellMods(items, items)).toEqual([]);
  });

  it("hides equipped Rank 10 and shows Rank 0 duplicates", () => {
    const r10 = makeMod({
      internalName: `${SERRATION}#r10m10`,
      rank: 10,
      amount: 1,
      equipped: true,
      equippedCount: 1,
    });
    const r0 = makeMod({ internalName: `${SERRATION}#r0m10`, rank: 0, amount: 3 });
    expect(filterSafeToSellMods([r10, r0], [r10, r0])).toEqual([r0]);
  });

  it("hides unequipped Rank 10 when a higher copy exists and shows Rank 0 duplicates", () => {
    const r10 = makeMod({ internalName: `${SERRATION}#r10m10`, rank: 10, amount: 1 });
    const r0 = makeMod({ internalName: `${SERRATION}#r0m10`, rank: 0, amount: 2 });
    expect(filterSafeToSellMods([r10, r0], [r10, r0])).toEqual([r0]);
  });

  it("subtracts equippedCount on duplicate max-rank rows (Option A)", () => {
    const r10 = makeMod({
      internalName: `${SERRATION}#r10m10`,
      rank: 10,
      amount: 2,
      equipped: true,
      equippedCount: 1,
      equippedIn: ["Excalibur"],
      equippedSummary: "Excalibur",
    });
    const result = filterSafeToSellMods([r10], [r10]);
    expect(result).toHaveLength(1);
    expect(result[0]?.amount).toBe(1);
    expect(result[0]?.equipped).toBe(false);
    expect(result[0]?.equippedCount).toBe(0);
    expect(result[0]?.equippedSummary).toBeNull();
  });

  it("keeps intentionally half-ranked mods hidden when unequipped", () => {
    const r5 = makeMod({ internalName: `${FLEETING}#r5m5`, rank: 5, amount: 1 });
    const r4 = makeMod({ internalName: `${FLEETING}#r4m5`, rank: 4, amount: 1 });
    expect(filterSafeToSellMods([r5, r4], [r5, r4])).toEqual([]);
  });

  it("keeps one copy when only Rank 0 duplicates exist (5x R0 -> 4x sellable)", () => {
    const r0 = makeMod({ internalName: `${SERRATION}#r0m10`, rank: 0, amount: 5 });
    const result = filterSafeToSellMods([r0], [r0]);
    expect(result).toHaveLength(1);
    expect(result[0]?.amount).toBe(4);
  });

  it("hides safety-locked mods", () => {
    const r0 = makeMod({ internalName: `${SERRATION}#r0m10`, rank: 0, amount: 4 });
    expect(filterSafeToSellMods([r0], [r0], () => makeVerdict(4, 0, true))).toEqual([]);
  });

  it("clamps sellable count to safety verdict safe quantity", () => {
    const r0 = makeMod({ internalName: `${SERRATION}#r0m10`, rank: 0, amount: 5 });
    const result = filterSafeToSellMods([r0], [r0], () => makeVerdict(5, 2, false));
    expect(result).toHaveLength(1);
    expect(result[0]?.amount).toBe(2);
  });
});
