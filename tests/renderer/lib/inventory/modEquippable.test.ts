import { describe, expect, it } from "vitest";
import { extractMaxRankStats } from "../../../../config/shared/modInfo.js";
import { formatModEquippable } from "../../../../src/lib/inventory/modEquippable.js";

describe("extractMaxRankStats", () => {
  it("picks the last non-empty levelStats entry", () => {
    const levelStats = [
      { stats: ["+15% Melee Damage"] },
      { stats: ["+30% Melee Damage"] },
      { stats: ["+165% Melee Damage"] },
    ];
    expect(extractMaxRankStats(levelStats)).toEqual(["+165% Melee Damage"]);
  });

  it("strips Warframe color and hint tags and splits on LINE_SEPARATOR", () => {
    const levelStats = [
      {
        stats: [
          "Enemies explode on death, dealing 450 <DT_CORROSIVE_COLOR>Corrosive Damage (+45% Enemy Max Health) in a 15m radius.",
          "+30% Fire Rate<LINE_SEPARATOR>-15% Recoil <LOWER_IS_BETTER>",
        ],
      },
    ];
    expect(extractMaxRankStats(levelStats)).toEqual([
      "Enemies explode on death, dealing 450 Corrosive Damage (+45% Enemy Max Health) in a 15m radius.",
      "+30% Fire Rate",
      "-15% Recoil",
    ]);
  });

  it("returns undefined for missing, empty, or malformed input", () => {
    expect(extractMaxRankStats(undefined)).toBeUndefined();
    expect(extractMaxRankStats([])).toBeUndefined();
    expect(extractMaxRankStats([{ stats: [] }, { stats: ["   "] }])).toBeUndefined();
  });

  it("falls back to an earlier rank when the last entry has empty stats", () => {
    expect(extractMaxRankStats([{ stats: ["+50% Health"] }, { stats: [] }])).toEqual([
      "+50% Health",
    ]);
  });

  it("splits literal escaped newlines and deduplicates repeated lines", () => {
    const levelStats = [
      {
        stats: [
          "Gain 0.30 maximum Energy per Armor point, up to 1000 Energy.\\n+1 Arcane Revive",
          "+1 Arcane Revive",
        ],
      },
    ];
    expect(extractMaxRankStats(levelStats)).toEqual([
      "Gain 0.30 maximum Energy per Armor point, up to 1000 Energy.",
      "+1 Arcane Revive",
    ]);
  });
});

describe("formatModEquippable", () => {
  it("deduplicates identical slot and compat names", () => {
    expect(formatModEquippable({ type: "Melee Mod", mod: { compat: "Melee", sources: [] } })).toBe(
      "Melee",
    );
  });

  it("formats stance mods with Melee · Stance · weapon class", () => {
    expect(
      formatModEquippable({ type: "Stance Mod", mod: { compat: "Daggers", sources: [] } }),
    ).toBe("Melee · Stance · Daggers");
    expect(
      formatModEquippable({ type: "Stance Mod", mod: { compat: "Swords", sources: [] } }),
    ).toBe("Melee · Stance · Swords");
    expect(formatModEquippable({ type: "Stance Mod" })).toBe("Melee · Stance");
  });

  it("shows slot and specific weapon/frame/subtype", () => {
    expect(
      formatModEquippable({ type: "Shotgun Mod", mod: { compat: "Sobek", sources: [] } }),
    ).toBe("Shotgun · Sobek");
    expect(
      formatModEquippable({ type: "Warframe Mod", mod: { compat: "Trinity", sources: [] } }),
    ).toBe("Warframe · Trinity");
    expect(
      formatModEquippable({ type: "Primary Mod", mod: { compat: "Rifle", sources: [] } }),
    ).toBe("Primary · Rifle");
    expect(
      formatModEquippable({ type: "Secondary Mod", mod: { compat: "Pistol", sources: [] } }),
    ).toBe("Secondary · Pistol");
  });

  it("handles Aura and cross-family standalone slots like Parazon", () => {
    expect(
      formatModEquippable({ type: "Warframe Mod", mod: { compat: "AURA", sources: [] } }),
    ).toBe("Warframe · Aura");
    expect(
      formatModEquippable({ type: "Warframe Mod", mod: { compat: "Parazon", sources: [] } }),
    ).toBe("Parazon");
  });

  it("falls back to PEP compatName when mod.compat is missing", () => {
    expect(formatModEquippable({ type: "MELEE", compatName: "Melee" })).toBe("Melee");
    expect(formatModEquippable({ type: "PRIMARY", compatName: "Rifle" })).toBe("Primary · Rifle");
  });

  it("returns null for empty entries", () => {
    expect(formatModEquippable(null)).toBeNull();
    expect(formatModEquippable(undefined)).toBeNull();
    expect(formatModEquippable({})).toBeNull();
  });
});
