import { describe, expect, it } from "vitest";

import {
  describeEquippedOn,
  indexEquippedOn,
  usesAtRank,
} from "../../../../src/lib/inventory/equippedOn.js";
import type { ItemDbEntry } from "../../../../src/types/inventory.js";

const SERRATION = "/Lotus/Upgrades/Mods/Rifle/WeaponDamageAmountMod";
const VITALITY = "/Lotus/Upgrades/Mods/Warframe/AvatarHealthMaxMod";
const RHINO = "/Lotus/Powersuits/Rhino/RhinoPrime";
const ASH = "/Lotus/Powersuits/Ninja/AshPrime";
const BRATON = "/Lotus/Weapons/Tenno/Rifle/BratonPrime";
const BLADE = "/Lotus/Powersuits/Excalibur/DoomSword";

const data = {
  Upgrades: [
    { ItemType: SERRATION, ItemId: { $oid: "s10" }, UpgradeFingerprint: '{"lvl":10}' },
    { ItemType: SERRATION, ItemId: { $oid: "s5" }, UpgradeFingerprint: '{"lvl":5}' },
    { ItemType: VITALITY, ItemId: { $oid: "v10" }, UpgradeFingerprint: '{"lvl":10}' },
  ],
  Suits: [
    {
      ItemType: RHINO,
      Configs: [{ Upgrades: ["v10", "", "gone"] }, {}, { Upgrades: ["v10"], PvpUpgrades: ["v10"] }],
    },
    { ItemType: ASH, Configs: [{ Upgrades: [VITALITY] }] },
  ],
  LongGuns: [{ ItemType: BRATON, Configs: [{ Upgrades: ["s10"] }, { Upgrades: ["s5"] }] }],
  SpecialItems: [{ ItemType: BLADE, Configs: [null, { Upgrades: ["s5"] }] }],
  Boosters: [{ ItemType: "/Lotus/Booster" }],
};

const itemDb = {
  [RHINO]: { name: "Rhino Prime", displayName: "라이노 프라임" },
  [ASH]: { name: "Ash Prime", displayName: "애쉬 프라임" },
  [BRATON]: { name: "Braton Prime" },
  [BLADE]: { name: "Exalted Blade" },
} as unknown as Record<string, ItemDbEntry>;

function equippedOn(mod: string, rank: number | null = null) {
  return describeEquippedOn(usesAtRank(indexEquippedOn(data).get(mod) ?? [], rank), itemDb);
}

describe("equipped on", () => {
  it("lists every frame holding the mod with its builds, unranked copies included", () => {
    expect(equippedOn(VITALITY)).toEqual([
      {
        kind: "warframes",
        rows: [
          { name: "Rhino Prime", displayName: "라이노 프라임", configs: "A, C" },
          { name: "Ash Prime", displayName: "애쉬 프라임", configs: "A" },
        ],
      },
    ]);
  });

  it("joins every ranked copy of one mod and groups the gear", () => {
    expect(equippedOn(SERRATION)).toEqual([
      { kind: "weapons", rows: [{ name: "Braton Prime", configs: "A, B" }] },
      { kind: "other", rows: [{ name: "Exalted Blade", configs: "B" }] },
    ]);
  });

  it("tells the copies of one mod apart by rank", () => {
    expect(equippedOn(SERRATION, 10)).toEqual([
      { kind: "weapons", rows: [{ name: "Braton Prime", configs: "A" }] },
    ]);
    expect(equippedOn(SERRATION, 5)).toEqual([
      { kind: "weapons", rows: [{ name: "Braton Prime", configs: "B" }] },
      { kind: "other", rows: [{ name: "Exalted Blade", configs: "B" }] },
    ]);
    expect(equippedOn(SERRATION, 0)).toEqual([]);
    expect(equippedOn(VITALITY, 0)[0].rows.map((row) => row.name)).toEqual(["Ash Prime"]);
  });

  it("has nothing for a mod in no build, or without an inventory", () => {
    expect(equippedOn("/Lotus/Upgrades/Mods/Rifle/Unused")).toEqual([]);
    expect(indexEquippedOn(null).size).toBe(0);
  });
});
