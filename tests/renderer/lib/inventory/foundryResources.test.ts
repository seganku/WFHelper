import { describe, expect, it } from "vitest";

import {
  foundryClaimableProducts,
  isFoundryBuildClaimable,
  parseFoundry,
} from "../../../../src/lib/inventory/foundryResources.js";
import type {
  FoundryBuildingItem,
  FoundryData,
  ItemDbEntry,
} from "../../../../src/types/inventory.js";

const NOW = Date.UTC(2026, 0, 2, 12, 0, 0);

function building(overrides: Partial<FoundryBuildingItem>): FoundryBuildingItem {
  return {
    name: "Build",
    imageUrl: null,
    endDate: null,
    uniqueName: null,
    productUniqueName: null,
    category: "Misc",
    ingredients: [],
    buildPrice: 0,
    ...overrides,
  };
}

function foundry(builds: FoundryBuildingItem[]): FoundryData {
  return { building: builds, recipes: [] };
}

describe("isFoundryBuildClaimable", () => {
  it("claims a build whose end date has passed and not one still running", () => {
    expect(isFoundryBuildClaimable({ endDate: new Date(NOW - 1) }, NOW)).toBe(true);
    expect(isFoundryBuildClaimable({ endDate: new Date(NOW + 1) }, NOW)).toBe(false);
  });

  it("claims a build whose end date is exactly now", () => {
    expect(isFoundryBuildClaimable({ endDate: new Date(NOW) }, NOW)).toBe(true);
  });

  it("leaves a build without an end date running", () => {
    expect(isFoundryBuildClaimable({ endDate: null }, NOW)).toBe(false);
  });
});

describe("foundryClaimableProducts", () => {
  it("collects the finished products and skips the ones still building", () => {
    const products = foundryClaimableProducts(
      foundry([
        building({
          endDate: new Date(NOW - 60_000),
          uniqueName: "/Recipes/LexPrimeBlueprint",
          productUniqueName: "/W/LexPrime",
        }),
        building({
          endDate: new Date(NOW + 60_000),
          uniqueName: "/Recipes/SomaPrimeBlueprint",
          productUniqueName: "/W/SomaPrime",
        }),
      ]),
      NOW,
    );

    expect([...products]).toEqual(["/W/LexPrime"]);
  });

  it("falls back to the blueprint when the recipe did not resolve a product", () => {
    const products = foundryClaimableProducts(
      foundry([
        building({
          endDate: new Date(NOW - 1),
          uniqueName: "/Recipes/UnmappedThingBlueprint",
          productUniqueName: null,
        }),
      ]),
      NOW,
    );

    expect([...products]).toEqual(["/Recipes/UnmappedThingBlueprint"]);
  });

  it("skips a finished build that names nothing at all", () => {
    expect(
      foundryClaimableProducts(foundry([building({ endDate: new Date(NOW - 1) })]), NOW).size,
    ).toBe(0);
  });
});

describe("parseFoundry alternate blueprint resolution", () => {
  it("resolves category via buildsProduct and uses blueprintRecipe when another recipe owns the product", () => {
    const productUn = "/Lotus/Weapons/Tenno/Melee/Swords/KatanaAndWakizashi/LowKatana";
    const canonicalBpUn = "/Lotus/Types/Recipes/Weapons/ConvertKatanaBlueprint";
    const altBpUn = "/Lotus/Types/Recipes/Weapons/LowKatanaBlueprint";
    const nikanaUn = "/Lotus/Weapons/Tenno/Melee/Swords/KatanaAndWakizashi/Katana";
    const formaUn = "/Lotus/Types/Items/MiscItems/Forma";

    const db: Record<string, ItemDbEntry> = {
      [productUn]: {
        name: "Dragon Nikana",
        productCategory: "Melee",
        category: "Weapon",
        recipe: {
          buildPrice: 5000,
          buildTime: 43200,
          num: 1,
          blueprintUniqueName: canonicalBpUn,
          ingredients: [{ uniqueName: nikanaUn, count: 1 }],
        },
      },
      [canonicalBpUn]: {
        name: "Dragon Nikana Blueprint",
        buildsProduct: productUn,
      },
      [altBpUn]: {
        name: "Dragon Nikana Blueprint",
        buildsProduct: productUn,
        blueprintRecipe: {
          buildPrice: 20000,
          buildTime: 86400,
          num: 1,
          blueprintUniqueName: altBpUn,
          ingredients: [{ uniqueName: formaUn, count: 1 }],
        },
      },
    };

    const parsed = parseFoundry(
      {
        Recipes: [
          { ItemType: canonicalBpUn, ItemCount: 1 },
          { ItemType: altBpUn, ItemCount: 2 },
        ],
      },
      db,
    );

    expect(parsed.recipes).toHaveLength(2);
    expect(parsed.recipes[0]).toMatchObject({
      uniqueName: canonicalBpUn,
      productUniqueName: productUn,
      category: "Melee",
      buildPrice: 5000,
      buildTime: 43200,
      ingredients: [{ uniqueName: nikanaUn, count: 1 }],
    });
    expect(parsed.recipes[1]).toMatchObject({
      uniqueName: altBpUn,
      productUniqueName: productUn,
      category: "Melee",
      count: 2,
      buildPrice: 20000,
      buildTime: 86400,
      ingredients: [{ uniqueName: formaUn, count: 1 }],
    });
  });
});
