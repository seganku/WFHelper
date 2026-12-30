import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../services/worldStateFetch", () => ({
  fetchJsonWithTimeout: vi.fn(),
}));

vi.mock("../../config/shared/fetchWithTimeout", () => ({
  fetchWithTimeout: vi.fn(),
}));

import { fetchAndParse } from "../../services/worldStateParser";
import { fetchWithTimeout } from "../../config/shared/fetchWithTimeout";
import { fetchJsonWithTimeout } from "../../services/worldStateFetch";

const mockFetch = vi.mocked(fetchWithTimeout);
const mockFetchJson = vi.mocked(fetchJsonWithTimeout);

const DE_PRIMARY = "https://api.warframe.com/cdn/worldState.php";
const DE_LEGACY = "https://content.warframe.com/dynamic/worldState.php";
const ORACLE = "https://oracle.browse.wf/worldState.json";

function response(status: number, body: unknown): Awaited<ReturnType<typeof fetchWithTimeout>> {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Awaited<ReturnType<typeof fetchWithTimeout>>;
}

function worldStateUrls(): string[] {
  return [
    ...mockFetch.mock.calls.map((call) => String(call[0])),
    ...mockFetchJson.mock.calls.map((call) => String(call[0])),
  ].filter((url) => url === DE_PRIMARY || url === DE_LEGACY || url === ORACLE);
}

describe("world-state source chain", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockFetchJson.mockRejectedValue(new Error("no cycles in this test"));
  });

  it("uses DE first and never touches the community oracle", async () => {
    mockFetch.mockResolvedValue(response(200, { ActiveMissions: [] }));

    await fetchAndParse();

    expect(worldStateUrls()).toEqual([DE_PRIMARY]);
  });

  it("falls through to the legacy DE path, then the oracle", async () => {
    mockFetch.mockResolvedValue(response(404, {}));
    mockFetchJson.mockImplementation(async (url: string) => {
      if (url === ORACLE) return { ActiveMissions: [] };
      throw new Error("no cycles in this test");
    });

    await fetchAndParse();

    expect(worldStateUrls()).toEqual([DE_PRIMARY, DE_LEGACY, ORACLE]);
  });

  it("rejects an empty successful response and tries the next DE path", async () => {
    mockFetch.mockImplementation(async (input: string | URL | Request) =>
      response(200, String(input) === DE_PRIMARY ? {} : { ActiveMissions: [] }),
    );

    await fetchAndParse();

    expect(worldStateUrls()).toEqual([DE_PRIMARY, DE_LEGACY]);
  });

  it("rejects empty responses from both DE paths before using the oracle", async () => {
    mockFetch.mockResolvedValue(response(200, {}));
    mockFetchJson.mockImplementation(async (url: string) => {
      if (url === ORACLE) return { ActiveMissions: [] };
      throw new Error("no cycles in this test");
    });

    await fetchAndParse();

    expect(worldStateUrls()).toEqual([DE_PRIMARY, DE_LEGACY, ORACLE]);
  });

  it("throws instead of reporting an empty world when every source fails", async () => {
    mockFetch.mockResolvedValue(response(404, {}));

    await expect(fetchAndParse()).rejects.toThrow(/every world-state source failed/);
  });

  it("drops a malformed standing list from the community bounty fallback", async () => {
    mockFetch.mockResolvedValue(response(200, { ActiveMissions: [] }));
    const job = (standingStages: unknown, enemyLevels: unknown = [5, 15]) => ({
      type: "Capture",
      enemyLevels,
      standingStages,
    });
    mockFetchJson.mockImplementation(async (url: string) => {
      if (url.endsWith("/syndicateMissions")) {
        return [
          {
            syndicate: "Ostrons",
            syndicateKey: "Ostrons",
            expiry: "2099-01-01T00:00:00.000Z",
            jobs: [
              job([100, 100]),
              job(300),
              job({ 0: 300 }),
              job([100, "x", Number.NaN]),
              job([100, 100], ["5", "15"]),
              job([100, 100], [{ toString: null }, [3]]),
              job([100, 100], [true, Number.POSITIVE_INFINITY]),
            ],
          },
        ];
      }
      throw new Error("no cycles in this test");
    });

    const world = (await fetchAndParse()) as {
      bounties: Array<{ jobs: Array<{ standingStages: unknown; enemyLevels: unknown }> }>;
    };

    expect(world.bounties[0]!.jobs.map((j) => j.standingStages)).toEqual([
      [100, 100],
      [],
      [],
      [100, 0, 0],
      [100, 100],
      [100, 100],
      [100, 100],
    ]);
    expect(world.bounties[0]!.jobs[4]!.enemyLevels).toEqual([5, 15]);
    expect(world.bounties[0]!.jobs[5]!.enemyLevels).toEqual([0, 0]);
    expect(world.bounties[0]!.jobs[6]!.enemyLevels).toEqual([0, 0]);
  });

  it("falls back to CetusSyndicate.Expiry when oracle bounty-cycle fails", async () => {
    const expiryMs = Date.now() + 60 * 60_000;
    mockFetch.mockResolvedValue(
      response(200, {
        ActiveMissions: [],
        SyndicateMissions: [
          {
            Tag: "CetusSyndicate",
            Expiry: { $date: { $numberLong: String(expiryMs) } },
          },
        ],
      }),
    );

    const world = (await fetchAndParse()) as {
      cetusCycle: { isDay: boolean; expiry: string } | null;
      cambionCycle: { active: string; expiry: string } | null;
      earthCycle: { isDay: boolean; expiry: string } | null;
    };

    expect(world.cetusCycle).not.toBeNull();
    expect(world.cambionCycle).not.toBeNull();
    expect(world.earthCycle).not.toBeNull();
    expect(world.cetusCycle!.isDay).toBe(true);
    expect(world.cambionCycle!.active).toBe("fass");
    expect(world.earthCycle!.isDay).toBe(true);
    expect(world.cetusCycle!.expiry).toBe(new Date(expiryMs - 3_000_000).toISOString());
  });

  it("prefers oracle bounty-cycle over CetusSyndicate.Expiry when both succeed", async () => {
    const rawExpiryMs = Date.now() + 10 * 60_000; // night/vome
    const oracleExpiryMs = Date.now() + 60 * 60_000; // day/fass
    mockFetch.mockResolvedValue(
      response(200, {
        ActiveMissions: [],
        SyndicateMissions: [
          {
            Tag: "CetusSyndicate",
            Expiry: { $date: { $numberLong: String(rawExpiryMs) } },
          },
        ],
      }),
    );
    mockFetchJson.mockImplementation(async (url: string) => {
      if (url.endsWith("/bounty-cycle")) return { expiry: oracleExpiryMs };
      throw new Error("not used in this test");
    });

    const world = (await fetchAndParse()) as {
      cetusCycle: { isDay: boolean; expiry: string } | null;
      cambionCycle: { active: string; expiry: string } | null;
    };

    expect(world.cetusCycle!.isDay).toBe(true);
    expect(world.cambionCycle!.active).toBe("fass");
    expect(world.cetusCycle!.expiry).toBe(new Date(oracleExpiryMs - 3_000_000).toISOString());
  });
});
