import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  WFCD_FEED_CATEGORIES,
  WFCD_FEED_MAX_STRING,
  WFCD_FEED_ROW_LIMITS,
  WFCD_ITEM_CATEGORIES,
  WFCD_ROW_FIELDS,
  isWfcdFeedCategory,
  trimWfcdCategory,
  trimWfcdRow,
} from "../../config/shared/wfcdCategories";

const DATA_DIR = path.join(process.cwd(), "node_modules", "@wfcd", "items", "data", "json");

describe("categories", () => {
  it("lists 16 distinct item categories and adds Components to the feed", () => {
    expect(WFCD_ITEM_CATEGORIES).toHaveLength(16);
    expect(new Set(WFCD_ITEM_CATEGORIES).size).toBe(16);
    expect(WFCD_FEED_CATEGORIES).toHaveLength(17);
    expect(WFCD_FEED_CATEGORIES.at(-1)).toBe("Components");
    for (const category of WFCD_FEED_CATEGORIES) {
      expect(isWfcdFeedCategory(category)).toBe(true);
      expect(WFCD_FEED_ROW_LIMITS[category].min).toBeLessThanOrEqual(
        WFCD_FEED_ROW_LIMITS[category].max,
      );
    }
    expect(isWfcdFeedCategory("Skins")).toBe(false);
    expect(isWfcdFeedCategory(7)).toBe(false);
  });

  it("pins the string length limit", () => {
    expect(WFCD_FEED_MAX_STRING).toBe(8192);
  });
});

describe("trimWfcdRow", () => {
  it("drops unknown keys and keeps spec order", () => {
    const row = {
      zzz: 1,
      patchlogs: [{ a: 1 }],
      tradable: true,
      name: "Serration",
      uniqueName: "/Lotus/Mod",
      levelStats: [{ stats: ["x"] }],
      tags: ["a", "b"],
      imageName: undefined,
    };
    const out = trimWfcdRow(row);
    expect(out).toEqual({
      uniqueName: "/Lotus/Mod",
      name: "Serration",
      tradable: true,
      tags: ["a", "b"],
      levelStats: [{ stats: ["x"] }],
    });
    expect(Object.keys(out ?? {})).toEqual([
      "uniqueName",
      "name",
      "tradable",
      "tags",
      "levelStats",
    ]);
    expect(Object.keys(WFCD_ROW_FIELDS)[0]).toBe("uniqueName");
  });

  it("is deterministic regardless of source key order", () => {
    const a = trimWfcdRow({ uniqueName: "/x", name: "n", ducats: 3 });
    const b = trimWfcdRow({ ducats: 3, name: "n", uniqueName: "/x" });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("projects nested drops, components and rewards", () => {
    const out = trimWfcdRow({
      uniqueName: "/Lotus/Frame",
      name: "Frame",
      drops: [
        { rarity: "Rare", chance: 0.1, location: "Here", type: "Blueprint", extra: 1 },
        "junk",
        null,
        [1],
      ],
      components: [
        {
          name: "Chassis",
          uniqueName: "/c",
          itemCount: 1,
          secret: true,
          drops: [{ location: "L", other: 2 }],
        },
      ],
      rewards: [
        {
          rarity: "Common",
          chance: 25.33,
          stray: 1,
          item: {
            name: "Forma",
            uniqueName: "/f",
            junk: 1,
            warframeMarket: { urlName: "forma", url_name: "forma", id: "i", other: 1 },
          },
        },
      ],
    });
    expect(out).toEqual({
      uniqueName: "/Lotus/Frame",
      name: "Frame",
      drops: [{ location: "Here", type: "Blueprint", chance: 0.1, rarity: "Rare" }],
      components: [{ uniqueName: "/c", name: "Chassis", itemCount: 1, drops: [{ location: "L" }] }],
      rewards: [
        {
          chance: 25.33,
          rarity: "Common",
          item: {
            uniqueName: "/f",
            name: "Forma",
            warframeMarket: { id: "i", urlName: "forma", url_name: "forma" },
          },
        },
      ],
    });
    const reward = (out?.rewards as Record<string, unknown>[])[0];
    expect(Object.keys(reward)).toEqual(["chance", "rarity", "item"]);
  });

  it("omits nested keys with the wrong shape", () => {
    const out = trimWfcdRow({
      uniqueName: "/x",
      name: "x",
      drops: { location: "L" },
      components: "no",
      rewards: [{ item: [1], chance: 1 }],
    });
    expect(out).toEqual({ uniqueName: "/x", name: "x", rewards: [{ chance: 1 }] });
  });

  it("returns null without a usable uniqueName", () => {
    expect(trimWfcdRow({ name: "x" })).toBeNull();
    expect(trimWfcdRow({ uniqueName: "", name: "x" })).toBeNull();
    expect(trimWfcdRow({ uniqueName: 4, name: "x" })).toBeNull();
    expect(trimWfcdRow({ uniqueName: "a".repeat(257), name: "x" })).toBeNull();
    expect(trimWfcdRow({ uniqueName: "a".repeat(256), name: "x" })).not.toBeNull();
    expect(trimWfcdRow(null)).toBeNull();
    expect(trimWfcdRow([])).toBeNull();
    expect(trimWfcdRow("x")).toBeNull();
  });

  it("returns null without a string name", () => {
    expect(trimWfcdRow({ uniqueName: "/x" })).toBeNull();
    expect(trimWfcdRow({ uniqueName: "/x", name: 1 })).toBeNull();
  });

  it("returns null when any kept string is too long", () => {
    const row = { uniqueName: "/x", name: "x" };
    const long = "a".repeat(WFCD_FEED_MAX_STRING + 1);
    expect(trimWfcdRow({ ...row, description: long })).toBeNull();
    expect(trimWfcdRow({ ...row, tags: ["ok", long] })).toBeNull();
    expect(trimWfcdRow({ ...row, drops: [{ location: long }] })).toBeNull();
    expect(trimWfcdRow({ ...row, ignored: long })).not.toBeNull();
    const edge = "a".repeat(WFCD_FEED_MAX_STRING);
    expect(trimWfcdRow({ ...row, description: edge })).not.toBeNull();
  });

  it("omits non-primitive values under a plain key", () => {
    const out = trimWfcdRow({
      uniqueName: "/x",
      name: "x",
      type: [[1]],
      description: [{ a: 1 }],
      tags: ["a", 1, null, false],
      ducats: 10,
      masterable: false,
    });
    expect(out).toEqual({
      uniqueName: "/x",
      name: "x",
      tags: ["a", 1, null, false],
      ducats: 10,
      masterable: false,
    });
  });
});

describe("trimWfcdCategory", () => {
  const rows = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      uniqueName: `/Lotus/${index}`,
      name: "Odonata",
      extra: 1,
    }));

  it("trims rows and counts the dropped ones", () => {
    const { min } = WFCD_FEED_ROW_LIMITS.Archwing;
    const result = trimWfcdCategory("Archwing", [...rows(min), { name: "no id" }]);
    expect(result?.rows).toHaveLength(min);
    expect(result?.dropped).toBe(1);
    expect(result?.rows[0]).toEqual({ uniqueName: "/Lotus/0", name: "Odonata" });
  });

  it("enforces the per-category limits", () => {
    const { min, max } = WFCD_FEED_ROW_LIMITS.Archwing;
    expect(trimWfcdCategory("Archwing", rows(min - 1))).toBeNull();
    expect(trimWfcdCategory("Archwing", rows(min))).not.toBeNull();
    expect(trimWfcdCategory("Archwing", rows(max))).not.toBeNull();
    expect(trimWfcdCategory("Archwing", rows(max + 1))).toBeNull();
    expect(trimWfcdCategory("Archwing", [])).toBeNull();
  });

  it("returns null for rows that are not an array", () => {
    expect(trimWfcdCategory("Mods", { rows: [] })).toBeNull();
    expect(trimWfcdCategory("Mods", null)).toBeNull();
    expect(trimWfcdCategory("Mods", "x")).toBeNull();
  });
});

describe("installed @wfcd/items data", () => {
  it.each(["Mods", "Relics", "Components"] as const)("trims every %s row", (category) => {
    const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, `${category}.json`), "utf8")) as {
      uniqueName: string;
      name: string;
    }[];
    const result = trimWfcdCategory(category, raw);
    expect(result).not.toBeNull();
    expect(result?.dropped).toBe(0);
    expect(result?.rows).toHaveLength(raw.length);
    result?.rows.forEach((row, index) => {
      expect(row.uniqueName).toBe(raw[index].uniqueName);
      expect(row.name).toBe(raw[index].name);
    });
  });
});
