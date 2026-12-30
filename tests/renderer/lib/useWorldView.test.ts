import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildFissureRows,
  loadCollapsedSections,
  toggleCollapsedSection,
} from "../../../src/lib/world/useWorldView.js";
import type { Fissure } from "../../../src/types/world.js";

const NOW = Date.parse("2026-08-28T12:00:00.000Z");
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

const FISSURES: Fissure[] = [
  { tier: "Axi", node: "Axi Normal", missionType: "Survival", expiry: iso(50) },
  { tier: "Lith", node: "Lith Steel", missionType: "Capture", expiry: iso(40), isHard: true },
  { tier: "Lith", node: "Lith Normal", missionType: "Defense", expiry: iso(20) },
  { tier: "Meso", node: "Meso Storm", missionType: "Volatile", expiry: iso(30), isStorm: true },
  {
    tier: "Neo",
    node: "Neo Hard Storm",
    missionType: "Orphix",
    expiry: iso(35),
    isHard: true,
    isStorm: true,
  },
  { tier: "Lith", node: "Lith Steel Late", missionType: "Spy", expiry: iso(60), isHard: true },
  { tier: "Meso", node: "Meso Expired", missionType: "Rescue", expiry: iso(90), expired: true },
];

const nodes = (rows: Array<{ node?: string }>) => rows.map((r) => r.node);

describe("buildFissureRows in all mode", () => {
  it("merges normal and Steel Path rows and excludes Void Storms", () => {
    const all = buildFissureRows(FISSURES, "all", NOW, NOW);
    const normal = buildFissureRows(FISSURES, "normal", NOW, NOW);
    const steel = buildFissureRows(FISSURES, "steel", NOW, NOW);

    expect(nodes(all).sort()).toEqual([...nodes(normal), ...nodes(steel)].sort());
    expect(nodes(all)).not.toContain("Meso Storm");
    expect(nodes(all)).not.toContain("Neo Hard Storm");
  });

  it("keeps Void Storms in the railjack mode only", () => {
    const railjack = buildFissureRows(FISSURES, "railjack", NOW, NOW);
    expect(nodes(railjack)).toEqual(["Meso Storm", "Neo Hard Storm"]);
  });

  it("lists Tau fissures only under tau and all, not normal, steel, or railjack", () => {
    const withTau: Fissure[] = [
      ...FISSURES,
      {
        tier: "Omnia",
        node: "Coral, Perita",
        missionType: "Harvest",
        expiry: iso(45),
        isTau: true,
      },
      {
        tier: "Omnia",
        node: "Survival, Fornax",
        missionType: "Survival",
        expiry: iso(25),
        isHard: true,
        isTau: true,
      },
    ];
    expect(nodes(buildFissureRows(withTau, "tau", NOW, NOW))).toEqual([
      "Survival, Fornax",
      "Coral, Perita",
    ]);
    expect(nodes(buildFissureRows(withTau, "all", NOW, NOW))).toContain("Coral, Perita");
    expect(nodes(buildFissureRows(withTau, "all", NOW, NOW))).toContain("Survival, Fornax");
    expect(nodes(buildFissureRows(withTau, "normal", NOW, NOW))).not.toContain("Coral, Perita");
    expect(nodes(buildFissureRows(withTau, "normal", NOW, NOW))).not.toContain("Survival, Fornax");
    expect(nodes(buildFissureRows(withTau, "steel", NOW, NOW))).not.toContain("Coral, Perita");
    expect(nodes(buildFissureRows(withTau, "steel", NOW, NOW))).not.toContain("Survival, Fornax");
    expect(nodes(buildFissureRows(withTau, "railjack", NOW, NOW))).not.toContain("Coral, Perita");
    expect(nodes(buildFissureRows(withTau, "railjack", NOW, NOW))).not.toContain(
      "Survival, Fornax",
    );
  });

  it("orders by tier then by expiry, same as the single-mode lists", () => {
    const all = buildFissureRows(FISSURES, "all", NOW, NOW);
    expect(nodes(all)).toEqual(["Lith Normal", "Lith Steel", "Lith Steel Late", "Axi Normal"]);

    // The merge must not reshuffle either source list relative to itself.
    const normal = buildFissureRows(FISSURES, "normal", NOW, NOW);
    const steel = buildFissureRows(FISSURES, "steel", NOW, NOW);
    expect(nodes(all.filter((r) => r.sourceMode === "normal"))).toEqual(nodes(normal));
    expect(nodes(all.filter((r) => r.sourceMode === "steel"))).toEqual(nodes(steel));
  });

  it("tags every row with its source mode", () => {
    const all = buildFissureRows(FISSURES, "all", NOW, NOW);
    expect(all.map((r) => [r.node, r.sourceMode])).toEqual([
      ["Lith Normal", "normal"],
      ["Lith Steel", "steel"],
      ["Lith Steel Late", "steel"],
      ["Axi Normal", "normal"],
    ]);
    expect(buildFissureRows(FISSURES, "railjack", NOW, NOW).map((r) => r.sourceMode)).toEqual([
      "railjack",
      "railjack",
    ]);
  });

  it("still drops expired and about-to-expire fissures", () => {
    const soon: Fissure[] = [
      { tier: "Lith", node: "Almost Gone", expiry: new Date(NOW + 500).toISOString() },
      { tier: "Lith", node: "Alive", expiry: iso(10), isHard: true },
    ];
    expect(nodes(buildFissureRows(soon, "all", NOW, NOW))).toEqual(["Alive"]);
    expect(nodes(buildFissureRows(FISSURES, "all", NOW, NOW))).not.toContain("Meso Expired");
  });
});

describe("collapsed sections shared by two sections on one tab", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubStorage(): Map<string, string> {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
    return store;
  }

  it("keeps each section's toggle when both write from their own older snapshot", () => {
    stubStorage();
    let timers = loadCollapsedSections();
    let dailies = loadCollapsedSections();

    timers = toggleCollapsedSection(timers, "custom-timers");
    dailies = toggleCollapsedSection(dailies, "dailies");
    timers = toggleCollapsedSection(timers, "custom-timers");
    toggleCollapsedSection(dailies, "dailies");
    timers = toggleCollapsedSection(timers, "custom-timers");

    // Timers toggled three times, dailies twice; nothing was overwritten.
    expect(loadCollapsedSections()).toEqual({ "custom-timers": true, dailies: false });
    expect(timers).toEqual({ "custom-timers": true, dailies: false });
  });

  it("does not store the bounty sections, which only live for the session", () => {
    const store = stubStorage();
    const next = toggleCollapsedSection({ "bounty-a-1": true }, "dailies");
    expect(next).toEqual({ "bounty-a-1": true, dailies: true });
    expect(JSON.parse(store.get([...store.keys()][0])!)).toEqual({ dailies: true });
  });
});
