import { beforeEach, describe, expect, it, vi } from "vitest";

import { RIVENS_SEARCH_AUCTIONS } from "../../config/shared/ipcChannels";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

const h = vi.hoisted(() => ({
  handlers: new Map<string, unknown>(),
  searchSimilarRivens: vi.fn(),
  gradeWfmContract: vi.fn(),
  getCachedRivenWeaponName: vi.fn(),
}));

vi.mock("../../ipc/ipcSecurity", () => ({
  assertMainRendererSender: vi.fn(),
  handleAuthorized: (channel: string, _guard: unknown, handler: unknown) => {
    h.handlers.set(channel, handler);
  },
}));
vi.mock("../../ipc/context", () => ({ default: {} }));
vi.mock("../../services/rivenFingerprint", () => ({}));
vi.mock("../../services/rivenGrading", () => ({ gradeWfmContract: h.gradeWfmContract }));
vi.mock("../../services/rivenBestAttributes", () => ({}));
vi.mock("../../services/rivenConstants", () => ({ isMultiplierTag: vi.fn() }));
vi.mock("../../services/wfmRivenItems", () => ({
  getRivenWeaponSlugs: vi.fn(),
  getCachedRivenWeaponName: h.getCachedRivenWeaponName,
  resolveRivenMarketSlug: (weapon: string) => (weapon === "Unknown" ? "" : "akarius"),
}));
vi.mock("../../services/rivenData", () => ({}));
vi.mock("../../services/wfmRivenSearch", () => ({ searchSimilarRivens: h.searchSimilarRivens }));

async function search(weapon: string): Promise<unknown> {
  h.handlers.clear();
  vi.resetModules();
  (await import("../../ipc/rivensIpc")).register();
  return (h.handlers.get(RIVENS_SEARCH_AUCTIONS) as Handler)({}, weapon, [], []);
}

describe("riven auction search over IPC", () => {
  beforeEach(() => {
    h.searchSimilarRivens.mockReset();
    h.gradeWfmContract.mockReset();
    h.getCachedRivenWeaponName.mockReset();
    h.getCachedRivenWeaponName.mockReturnValue(null);
  });

  it("carries listings with an ok status", async () => {
    h.searchSimilarRivens.mockResolvedValue({ status: "ok", listings: [{ id: "a1" }] });

    expect(await search("Akarius")).toEqual({ status: "ok", listings: [{ id: "a1" }] });
  });

  it("keeps a real empty answer an ok status with no listings", async () => {
    h.searchSimilarRivens.mockResolvedValue({ status: "ok", listings: [] });

    expect(await search("Akarius")).toEqual({ status: "ok", listings: [] });
  });

  it("reports unavailable with a warframe.market link and error detail instead of an empty list", async () => {
    h.searchSimilarRivens.mockResolvedValue({ status: "unavailable", reason: "clearance-empty" });

    expect(await search("Akarius")).toEqual({
      status: "unavailable",
      marketUrl: "https://warframe.market/auctions/search?type=riven&weapon_url_name=akarius",
      reason: "clearance-empty",
    });

    h.searchSimilarRivens.mockResolvedValue({
      status: "unavailable",
      reason: "rate-limited",
      retryAfterSec: 12,
    });

    expect(await search("Akarius")).toEqual({
      status: "unavailable",
      marketUrl: "https://warframe.market/auctions/search?type=riven&weapon_url_name=akarius",
      reason: "rate-limited",
      retryAfterSec: 12,
    });

    h.searchSimilarRivens.mockResolvedValue({
      status: "unavailable",
      reason: "server-error",
      httpStatus: 502,
    });

    expect(await search("Akarius")).toEqual({
      status: "unavailable",
      marketUrl: "https://warframe.market/auctions/search?type=riven&weapon_url_name=akarius",
      reason: "server-error",
      httpStatus: 502,
    });
  });

  it("answers an unknown weapon as ok and empty without searching", async () => {
    expect(await search("Unknown")).toEqual({ status: "ok", listings: [] });
    expect(h.searchSimilarRivens).not.toHaveBeenCalled();
  });

  it("enriches listings with per-stat grades and alert-identical whispers", async () => {
    h.getCachedRivenWeaponName.mockReturnValue("Akarius");
    h.gradeWfmContract.mockReturnValue({
      overallGrade: "A",
      attributeGrade: "Good",
      stats: [
        { grade: "S", rollFloat: 0.99 },
        { grade: "B-", rollFloat: 0.42 },
      ],
    });
    h.searchSimilarRivens.mockResolvedValue({
      status: "ok",
      listings: [
        {
          id: "a1",
          seller: "TennoSeller",
          sellerStatus: "ingame",
          platinum: 120,
          buyoutPrice: 120,
          startingPrice: null,
          isDirectSell: true,
          rerolls: 4,
          modRank: 8,
          rivenName: "[visi-croni]",
          weaponUrlName: "akarius",
          polarity: "madurai",
          stats: [
            { urlName: "base_damage_/_melee_damage", name: "Damage", value: 165, positive: true },
            { urlName: "fire_rate_/_attack_speed", name: "Fire Rate", value: -35, positive: false },
          ],
        },
        {
          id: "a2-bid",
          seller: "BidSeller",
          sellerStatus: "ingame",
          platinum: 50,
          buyoutPrice: null,
          startingPrice: 50,
          isDirectSell: false,
          rerolls: 0,
          modRank: 0,
          rivenName: "crita-acri",
          weaponUrlName: "akarius",
          stats: [
            { urlName: "critical_chance", name: "Critical Chance", value: 12, positive: true },
          ],
        },
      ],
    });

    const res = (await search("Akarius")) as {
      status: string;
      listings: Array<Record<string, unknown>>;
    };
    expect(res.status).toBe("ok");
    expect(res.listings[0]).toMatchObject({
      whisper:
        '/w TennoSeller Hi! I want to buy: "Akarius Visi-croni" for 120 platinum. (warframe.market via WFHelper)',
      stats: [
        {
          urlName: "base_damage_/_melee_damage",
          name: "Damage",
          value: 165,
          positive: true,
          grade: "S",
        },
        {
          urlName: "fire_rate_/_attack_speed",
          name: "Fire Rate",
          value: -35,
          positive: false,
          grade: "B-",
        },
      ],
    });
    expect(res.listings[1]?.whisper).toBeUndefined();
  });
});
