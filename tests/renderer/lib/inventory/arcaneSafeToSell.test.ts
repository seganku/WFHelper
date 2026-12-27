import { describe, expect, it } from "vitest";

import {
  arcaneBaseKey,
  filterSafeToSellArcanes,
  type ArcaneSafeToSellItem,
} from "../../../../src/lib/inventory/arcaneSafeToSell.js";

function makeArcane(
  overrides: Partial<ArcaneSafeToSellItem> & Pick<ArcaneSafeToSellItem, "internalName" | "rank">,
): ArcaneSafeToSellItem {
  return {
    amount: 1,
    currentlyOwned: true,
    equipped: false,
    ...overrides,
  };
}

describe("arcaneBaseKey", () => {
  it("strips ranked instance suffixes and prefers uniqueName", () => {
    expect(
      arcaneBaseKey({ internalName: "/Lotus/Upgrades/CosmeticEnhancers/Energize#r5m5" }),
    ).toBe("/Lotus/Upgrades/CosmeticEnhancers/Energize");
    expect(
      arcaneBaseKey({
        internalName: "Energize#r0m5",
        uniqueName: "/Lotus/Upgrades/CosmeticEnhancers/Energize",
      }),
    ).toBe("/Lotus/Upgrades/CosmeticEnhancers/Energize");
  });
});

describe("filterSafeToSellArcanes", () => {
  const ENERGIZE = "/Lotus/Upgrades/CosmeticEnhancers/Energize";
  const AEGIS = "/Lotus/Upgrades/CosmeticEnhancers/Aegis";
  const GRACE = "/Lotus/Upgrades/CosmeticEnhancers/Grace";

  it("excludes arcanes with no Rank 5 copy even when lower-rank duplicates exist", () => {
    const items = [
      makeArcane({ internalName: `${AEGIS}#r0m5`, rank: 0, amount: 5 }),
      makeArcane({ internalName: `${AEGIS}#r4m5`, rank: 4, amount: 2 }),
    ];
    expect(filterSafeToSellArcanes(items, items)).toEqual([]);
  });

  it("keeps Rank 0 and Rank 4 duplicates and hides a single Rank 5 copy", () => {
    const items = [
      makeArcane({ internalName: `${ENERGIZE}#r0m5`, rank: 0, amount: 3 }),
      makeArcane({ internalName: `${ENERGIZE}#r4m5`, rank: 4, amount: 2 }),
      makeArcane({ internalName: `${ENERGIZE}#r5m5`, rank: 5, amount: 1, equipped: true }),
    ];
    expect(filterSafeToSellArcanes(items, items)).toEqual([items[0], items[1]]);
  });

  it("handles multiple Rank 5 copies by excluding equipped copies and keeping at least one", () => {
    // 2x R5, 1 equipped -> shows 1 unequipped spare
    const twoOneEquipped = [
      makeArcane({
        internalName: `${ENERGIZE}#r5m5`,
        rank: 5,
        amount: 2,
        equipped: true,
        equippedCount: 1,
        equippedIn: ["Excalibur"],
        equippedSummary: "Excalibur",
      }),
    ];
    expect(filterSafeToSellArcanes(twoOneEquipped, twoOneEquipped)).toEqual([
      {
        internalName: `${ENERGIZE}#r5m5`,
        rank: 5,
        amount: 1,
        currentlyOwned: true,
        equipped: false,
        equippedCount: 0,
        equippedIn: undefined,
        equippedSummary: null,
      },
    ]);

    // 2x R5, 0 equipped -> keeps 1, shows 1 spare
    const twoNoneEquipped = [
      makeArcane({ internalName: `${ENERGIZE}#r5m5`, rank: 5, amount: 2, equipped: false }),
    ];
    expect(filterSafeToSellArcanes(twoNoneEquipped, twoNoneEquipped)[0]?.amount).toBe(1);

    // 2x R5, 2 equipped -> excludes the row entirely
    const twoBothEquipped = [
      makeArcane({
        internalName: `${ENERGIZE}#r5m5`,
        rank: 5,
        amount: 2,
        equipped: true,
        equippedCount: 2,
      }),
    ];
    expect(filterSafeToSellArcanes(twoBothEquipped, twoBothEquipped)).toEqual([]);

    // 3x R5, 1 equipped -> shows 2 unequipped spares
    const threeOneEquipped = [
      makeArcane({
        internalName: `${ENERGIZE}#r5m5`,
        rank: 5,
        amount: 3,
        equipped: true,
        equippedCount: 1,
      }),
    ];
    expect(filterSafeToSellArcanes(threeOneEquipped, threeOneEquipped)[0]?.amount).toBe(2);
  });

  it("checks Rank 5 ownership against allArcanes even when items is pre-filtered", () => {
    const r0 = makeArcane({ internalName: `${GRACE}#r0m5`, rank: 0, amount: 4 });
    const r5 = makeArcane({ internalName: `${GRACE}#r5m5`, rank: 5, amount: 1 });
    expect(filterSafeToSellArcanes([r0], [r0, r5])).toEqual([r0]);
  });

  it("ignores unowned rows", () => {
    const unownedR5 = makeArcane({
      internalName: `${GRACE}#r5m5`,
      rank: 5,
      amount: 1,
      currentlyOwned: false,
    });
    const zeroR5 = makeArcane({ internalName: `${AEGIS}#r5m5`, rank: 5, amount: 0 });
    const graceR0 = makeArcane({ internalName: `${GRACE}#r0m5`, rank: 0, amount: 2 });
    const aegisR0 = makeArcane({ internalName: `${AEGIS}#r0m5`, rank: 0, amount: 2 });

    expect(
      filterSafeToSellArcanes([graceR0, aegisR0], [unownedR5, zeroR5, graceR0, aegisR0]),
    ).toEqual([]);
  });
});
