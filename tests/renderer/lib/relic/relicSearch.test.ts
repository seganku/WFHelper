import { describe, expect, it } from "vitest";

import {
  buildRelicSearchKeywordIndex,
  relicGroupHasMatchingReward,
  relicGroupMatchesSearch,
  relicSearchRewardKey,
  resolveUniqueRelicRewardSearchKey,
} from "../../../../config/shared/relicSearch.js";
import type { RelicDatabase, RelicGroup } from "../../../../src/types/relics.js";

function makeGroup(overrides: Partial<RelicGroup> = {}): RelicGroup {
  return {
    key: "Neo Z9",
    name: "Neo Z9",
    tier: "Neo",
    code: "Z9",
    imageUrl: null,
    qualities: {
      intact: {
        uniqueName: "/Lotus/Relics/NeoZ9Intact",
        rewards: [
          {
            name: "Braton Prime Barrel",
            rarity: "Common",
            chance: 25,
            urlName: "braton_prime_barrel",
            ducats: 15,
          },
          {
            name: "Saryn Prime Neuroptics",
            rarity: "Rare",
            chance: 2,
            urlName: "saryn_prime_neuroptics",
            ducats: 100,
          },
        ],
      },
    },
    ...overrides,
  };
}

describe("relicGroupMatchesSearch", () => {
  it("returns true for empty query (matches everything)", () => {
    expect(relicGroupMatchesSearch(makeGroup(), "")).toBe(true);
  });

  it("matches by relic name", () => {
    expect(relicGroupMatchesSearch(makeGroup(), "Neo Z9")).toBe(true);
  });

  it("matches by partial relic name (tier)", () => {
    expect(relicGroupMatchesSearch(makeGroup(), "Neo")).toBe(true);
  });

  it("matches by reward name", () => {
    expect(relicGroupMatchesSearch(makeGroup(), "Braton Prime")).toBe(true);
  });

  it("matches by reward urlName", () => {
    expect(relicGroupMatchesSearch(makeGroup(), "saryn prime neuroptics")).toBe(true);
  });

  it("matches compact query (no spaces)", () => {
    expect(relicGroupMatchesSearch(makeGroup(), "neoz9")).toBe(true);
  });

  it("matches multi-token query", () => {
    expect(relicGroupMatchesSearch(makeGroup(), "neo z9")).toBe(true);
  });

  it("returns false for non-matching query", () => {
    expect(relicGroupMatchesSearch(makeGroup(), "Axi A1")).toBe(false);
  });

  it("is case insensitive", () => {
    expect(relicGroupMatchesSearch(makeGroup(), "BRATON PRIME")).toBe(true);
  });

  it("strips stripped words like 'prime' and 'blueprint' for broader match", () => {
    // "Braton Barrel" should match because "prime" and "blueprint" are stripped from terms
    expect(relicGroupMatchesSearch(makeGroup(), "braton barrel")).toBe(true);
  });
});

describe("buildRelicSearchKeywordIndex", () => {
  it("returns empty for null/undefined db", () => {
    expect(buildRelicSearchKeywordIndex(null)).toEqual({});
    expect(buildRelicSearchKeywordIndex(undefined)).toEqual({});
  });

  it("returns empty for db with no groups", () => {
    const db: RelicDatabase = { groups: {}, byUniqueName: {} };
    expect(buildRelicSearchKeywordIndex(db)).toEqual({});
  });

  it("indexes quality uniqueNames with search terms", () => {
    const group = makeGroup();
    const db: RelicDatabase = {
      groups: { "Neo Z9": group },
      byUniqueName: {},
    };
    const index = buildRelicSearchKeywordIndex(db);
    expect(index["/Lotus/Relics/NeoZ9Intact"]).toBeDefined();
    expect(index["/Lotus/Relics/NeoZ9Intact"].length).toBeGreaterThan(0);
  });

  it("includes relic name and reward names in terms", () => {
    const group = makeGroup();
    const db: RelicDatabase = {
      groups: { "Neo Z9": group },
      byUniqueName: {},
    };
    const index = buildRelicSearchKeywordIndex(db);
    const terms = index["/Lotus/Relics/NeoZ9Intact"];
    expect(terms.some((t) => t.includes("neo z9"))).toBe(true);
    expect(terms.some((t) => t.includes("braton"))).toBe(true);
    expect(terms.some((t) => t.includes("saryn"))).toBe(true);
  });

  it("drops straight and typographic apostrophes alike", () => {
    const reward = (name: string) => ({
      name,
      rarity: "Common",
      chance: 25,
      urlName: null,
      ducats: null,
    });
    const group = makeGroup({
      qualities: {
        intact: {
          uniqueName: "/Lotus/Relics/NeoZ9Intact",
          rewards: [reward("Nyx's Mask"), reward("Nyx\u2019s Hood")],
        },
      },
    });
    const index = buildRelicSearchKeywordIndex({ groups: { "Neo Z9": group } });
    expect(index["/Lotus/Relics/NeoZ9Intact"]).toEqual(
      expect.arrayContaining(["nyxs mask", "nyxs hood"]),
    );
  });
});

describe("relicGroupHasMatchingReward", () => {
  it("matches rewards across a relic's qualities", () => {
    expect(
      relicGroupHasMatchingReward(makeGroup(), (reward) => reward.name.includes("Saryn")),
    ).toBe(true);
    expect(
      relicGroupHasMatchingReward(makeGroup(), (reward) => reward.name.includes("Forma")),
    ).toBe(false);
  });
});

describe("relicGroupMatchesSearch quality words", () => {
  const labels = {
    intact: "Intakt",
    exceptional: "Aussergewoehnlich",
    flawless: "Makellos",
    radiant: "Strahlend",
  };

  it("keeps groups owned at the typed refinement", () => {
    expect(relicGroupMatchesSearch(makeGroup(), "radiant", { ownedCounts: { radiant: 2 } })).toBe(
      true,
    );
    expect(relicGroupMatchesSearch(makeGroup(), "Radiant", { ownedCounts: { intact: 3 } })).toBe(
      false,
    );
    expect(relicGroupMatchesSearch(makeGroup(), "radiant", { ownedCounts: null })).toBe(false);
  });

  it("combines a refinement word with a text term", () => {
    expect(
      relicGroupMatchesSearch(makeGroup(), "radiant braton", { ownedCounts: { radiant: 1 } }),
    ).toBe(true);
    expect(
      relicGroupMatchesSearch(makeGroup(), "radiant saryn", { ownedCounts: { radiant: 1 } }),
    ).toBe(true);
    expect(
      relicGroupMatchesSearch(makeGroup(), "radiant nikana", { ownedCounts: { radiant: 1 } }),
    ).toBe(false);
  });

  it("understands the localised refinement label", () => {
    const options = { qualityLabels: labels, ownedCounts: { flawless: 1 } };
    expect(relicGroupMatchesSearch(makeGroup(), "Makellos", options)).toBe(true);
    expect(relicGroupMatchesSearch(makeGroup(), "Strahlend", options)).toBe(false);
  });

  it("understands a Chinese refinement label", () => {
    const zhLabels = {
      intact: "完整",
      exceptional: "优良",
      flawless: "完美无瑕",
      radiant: "光辉",
    };
    const options = { qualityLabels: zhLabels, ownedCounts: { radiant: 1 } };
    expect(relicGroupMatchesSearch(makeGroup(), "光辉", options)).toBe(true);
    expect(relicGroupMatchesSearch(makeGroup(), "完整", options)).toBe(false);
    expect(relicGroupMatchesSearch(makeGroup(), "完美无瑕", options)).toBe(false);
  });

  it("ignores refinement words without inventory data", () => {
    expect(relicGroupMatchesSearch(makeGroup(), "radiant")).toBe(true);
    expect(relicGroupMatchesSearch(makeGroup(), "radiant nikana")).toBe(false);
  });
});

describe("relicGroupHasMatchingReward", () => {
  it("tests every reward when the rows share one uniqueName", () => {
    const group = makeGroup();
    for (const reward of group.qualities.intact?.rewards ?? []) {
      reward.uniqueName = "/Lotus/Relics/NeoZ9Intact";
    }
    const seen: string[] = [];
    expect(
      relicGroupHasMatchingReward(group, (reward) => {
        seen.push(reward.name);
        return reward.name === "Saryn Prime Neuroptics";
      }),
    ).toBe(true);
    expect(seen).toEqual(["Braton Prime Barrel", "Saryn Prime Neuroptics"]);
  });
});

describe("resolveUniqueRelicRewardSearchKey", () => {
  const reward = (name: string, urlName: string) => ({
    name,
    rarity: "Common",
    chance: 25,
    urlName,
    ducats: 15,
  });

  const groups: RelicGroup[] = [
    makeGroup({
      key: "Axi V1",
      name: "Axi V1",
      tier: "Axi",
      code: "V1",
      qualities: {
        intact: {
          uniqueName: "/Lotus/Relics/AxiV1Intact",
          rewards: [
            reward("Vectis Prime Barrel", "vectis_prime_barrel"),
            reward("Vectis Prime Stock", "vectis_prime_stock"),
          ],
        },
        radiant: {
          uniqueName: "/Lotus/Relics/AxiV1Radiant",
          rewards: [
            reward("Vectis Prime Barrel", "vectis_prime_barrel"),
            reward("Vectis Prime Stock", "vectis_prime_stock"),
          ],
        },
      },
    }),
    makeGroup({
      key: "Neo V2",
      name: "Neo V2",
      tier: "Neo",
      code: "V2",
      qualities: {
        intact: {
          uniqueName: "/Lotus/Relics/NeoV2Intact",
          rewards: [
            reward("Vectis Prime Barrel", "vectis_prime_barrel"),
            reward("Venka Prime Blueprint", "venka_prime_blueprint"),
            reward("Braton Prime Barrel", "braton_prime_barrel"),
          ],
        },
      },
    }),
  ];

  it("canonicalizes reward keys using urlName when available and falls back to name", () => {
    expect(relicSearchRewardKey(reward("Vectis Prime Barrel", "vectis_prime_barrel"))).toBe(
      "vectis prime barrel",
    );
    expect(relicSearchRewardKey({ name: "Vectis Prime Barrel", urlName: null })).toBe(
      "vectis prime barrel",
    );
    expect(relicSearchRewardKey({})).toBe("");
  });

  it("returns the single reward key when a query uniquely identifies one item across relics", () => {
    expect(resolveUniqueRelicRewardSearchKey(groups, "Vectis prime ba")).toBe(
      "vectis prime barrel",
    );
    expect(resolveUniqueRelicRewardSearchKey(groups, "Venka Prime Blu")).toBe(
      "venka prime blueprint",
    );
    expect(resolveUniqueRelicRewardSearchKey(groups, "radiant vectis prime ba")).toBe(
      "vectis prime barrel",
    );
  });

  it("returns null for empty, quality-only, relic-only, or ambiguous queries", () => {
    expect(resolveUniqueRelicRewardSearchKey(groups, "")).toBeNull();
    expect(resolveUniqueRelicRewardSearchKey(groups, "radiant")).toBeNull();
    expect(resolveUniqueRelicRewardSearchKey(groups, "Axi V1")).toBeNull();
    expect(resolveUniqueRelicRewardSearchKey(groups, "Vectis Prime")).toBeNull();
    expect(resolveUniqueRelicRewardSearchKey(groups, "Barrel")).toBeNull();
    expect(resolveUniqueRelicRewardSearchKey(groups, "Prime")).toBeNull();
  });

  it("prefers exact and prefix matches over substring-shadowing rewards", () => {
    const shadowedGroups: RelicGroup[] = [
      makeGroup({
        key: "Lith S1",
        name: "Lith S1",
        tier: "Lith",
        code: "S1",
        qualities: {
          intact: {
            uniqueName: "/Lotus/Relics/LithS1Intact",
            rewards: [
              reward("Fang Prime Blade", "fang_prime_blade"),
              reward("Fang Prime Handle", "fang_prime_handle"),
              reward("Fang Prime Blueprint", "fang_prime_blueprint"),
              reward("Sarofang Prime Blade", "sarofang_prime_blade"),
              reward("Sarofang Prime Handle", "sarofang_prime_handle"),
              reward("Sarofang Prime Blueprint", "sarofang_prime_blueprint"),
              reward("Bo Prime Blueprint", "bo_prime_blueprint"),
              reward("Limbo Prime Blueprint", "limbo_prime_blueprint"),
              reward("Lex Prime Blueprint", "lex_prime_blueprint"),
              reward("Aklex Prime Blueprint", "aklex_prime_blueprint"),
              reward("Forma Blueprint", "forma_blueprint"),
              reward("2x Forma Blueprint", "2x_forma_blueprint"),
              reward("Ris", "ris"),
              reward("Paris Prime Blueprint", "paris_prime_blueprint"),
            ],
          },
        },
      }),
    ];

    expect(resolveUniqueRelicRewardSearchKey(shadowedGroups, "Fang prime bla")).toBe(
      "fang prime blade",
    );
    expect(resolveUniqueRelicRewardSearchKey(shadowedGroups, "Fang Prime H")).toBe(
      "fang prime handle",
    );
    expect(resolveUniqueRelicRewardSearchKey(shadowedGroups, "Fang Prime Blu")).toBe(
      "fang prime blueprint",
    );
    expect(resolveUniqueRelicRewardSearchKey(shadowedGroups, "Fang Prime")).toBeNull();
    expect(resolveUniqueRelicRewardSearchKey(shadowedGroups, "Bo Prime Blu")).toBe(
      "bo prime blueprint",
    );
    expect(resolveUniqueRelicRewardSearchKey(shadowedGroups, "Lex Prime Blu")).toBe(
      "lex prime blueprint",
    );
    expect(resolveUniqueRelicRewardSearchKey(shadowedGroups, "Forma Blueprint")).toBe(
      "forma blueprint",
    );
    expect(resolveUniqueRelicRewardSearchKey(shadowedGroups, "Ris")).toBe("ris");
  });
});
