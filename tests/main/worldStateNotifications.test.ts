import type { BrowserWindow } from "electron";
import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:child_process", () => ({
  execFile: vi.fn(),
  spawn: vi.fn(() => ({ unref: vi.fn() })),
}));

// Stands in for the channel layer's routing table; the real one has its own suite.
const channels = vi.hoisted(() => ({
  routes: { native: true, webhook: false },
  webhookSends: [] as Array<{ source: string; title: string; body: string }>,
}));

vi.mock("../../services/notificationChannels", () => ({
  dispatch: (
    payload: { source: string; title: string; body: string },
    deliverNative?: () => void,
  ) => {
    if (channels.routes.native) deliverNative?.();
    if (channels.routes.webhook) channels.webhookSends.push(payload);
  },
}));

const logged: string[] = [];
const warned: string[] = [];
vi.mock("../../services/logger", () => ({
  withScope: () => ({
    info: (...args: unknown[]) => logged.push(args.join(" ")),
    warn: (...args: unknown[]) => warned.push(args.join(" ")),
    error: () => {},
    debug: () => {},
    time: () => {},
    timeEnd: () => {},
  }),
}));

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";

import {
  OVERLAY_SETTINGS_DEFAULTS,
  type OverlaySettings,
} from "../../config/runtime/overlaySettings";
import { DB_GET_WORLD_STATE, NOTIFICATION_SOUND_PLAY } from "../../config/shared/ipcChannels";
import ctx from "../../ipc/context";
import * as worldStateIpc from "../../ipc/worldStateIpc";
import * as worldStateParser from "../../services/worldStateParser";

type IpcHandler = (event: unknown) => Promise<unknown>;

class MockNotification {
  static isSupported() {
    return true;
  }

  show() {}
}

function makeAuthorizedEvent() {
  const url = "file:///D:/app/renderer/dist/index.html";
  return {
    sender: {
      id: 101,
      getURL: () => url,
    },
    senderFrame: { url },
  };
}

function registerWorldStateHandler(): IpcHandler {
  const handlers = new Map<string, IpcHandler>();
  worldStateIpc.register({
    ipcMain: {
      handle: (channel: string, handler: IpcHandler) => {
        handlers.set(channel, handler);
      },
    },
    Notification: MockNotification,
  });

  const handler = handlers.get(DB_GET_WORLD_STATE);
  expect(handler).toBeTypeOf("function");
  return handler as IpcHandler;
}

const ORIGINAL_PLATFORM = process.platform;

function setPlatform(platform: string): void {
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
}

describe("world state desktop notifications", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    channels.routes = { native: true, webhook: false };
    channels.webhookSends.length = 0;
    ctx.mainWindow = {
      isDestroyed: () => false,
      webContents: { id: 101 },
    } as unknown as BrowserWindow;
  });

  afterEach(() => {
    worldStateIpc.__test__.reset();
    ctx.mainWindow = null;
    ctx.overlaySettings = { ...OVERLAY_SETTINGS_DEFAULTS } as OverlaySettings;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("fires a notification when a matching fissure appears", async () => {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      cycleAlertMinutesBefore: 0,
      bountyAlerts: [],
      fissureAlerts: [
        {
          id: "axi-capture",
          tier: "Axi",
          missionType: "Capture",
          steelPath: "normal",
          planet: "any",
        },
      ],
    };
    const sent: Array<{ title: string; body: string }> = [];
    worldStateIpc.__test__.setDesktopNotificationSender((title, body) => {
      sent.push({ title, body });
    });
    vi.spyOn(worldStateParser, "fetchAndParse")
      .mockResolvedValueOnce({ fissures: [] })
      .mockResolvedValueOnce({
        fissures: [
          {
            tier: "Axi",
            missionType: "Capture",
            node: "Marduk (Void)",
            expiry: "2026-04-29T12:00:00.000Z",
            isHard: false,
            expired: false,
          },
        ],
      });

    const handler = registerWorldStateHandler();
    await handler(makeAuthorizedEvent());
    worldStateIpc.__test__.expireCache();
    await handler(makeAuthorizedEvent());

    expect(sent).toHaveLength(1);
    expect(sent[0]?.title).toBe("Fissure Alert");
    expect(sent[0]?.body).toContain("Axi Capture");
    expect(sent[0]?.body).toContain("Marduk (Void)");
  });

  it("rings a watched bounty once when a rotation brings it back", async () => {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      cycleAlertMinutesBefore: 0,
      fissureAlerts: [],
      bountyAlerts: [
        {
          id: "safe",
          syndicateKey: "HexSyndicate",
          jobKey: "challenge:VaniaSafeCracker",
          missionType: "Survival",
        },
      ],
    };
    const sent: Array<{ title: string; body: string }> = [];
    worldStateIpc.__test__.setDesktopNotificationSender((title, body) => {
      sent.push({ title, body });
    });
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    const board = (expiry: string, challenge: string) => ({
      fissures: [],
      bounties: [
        {
          syndicate: "The Hex",
          syndicateKey: "HexSyndicate",
          expiry,
          jobs: [
            {
              type: "Survival",
              challenge: `/Lotus/Types/Challenges/Vania/${challenge}`,
              challengeDesc: "Crack 3 safes",
              enemyLevels: [95, 100],
            },
          ],
        },
      ],
    });
    vi.spyOn(worldStateParser, "fetchAndParse")
      // Up at startup: primes only, so opening the app does not ring.
      .mockResolvedValueOnce(board(at(60), "VaniaSafeCracker"))
      .mockResolvedValueOnce(board(at(210), "VaniaHighKillHard"))
      .mockResolvedValueOnce(board(at(360), "VaniaSafeCrackerHard"))
      // The same rotation polled again rings nothing new.
      .mockResolvedValueOnce(board(at(360), "VaniaSafeCrackerHard"));

    const handler = registerWorldStateHandler();
    for (let poll = 0; poll < 4; poll++) {
      if (poll > 0) worldStateIpc.__test__.expireCache();
      await handler(makeAuthorizedEvent());
    }

    expect(sent).toEqual([
      { title: "Bounty Alert", body: "The Hex: Survival 95-100 - Crack 3 safes" },
    ]);
  });

  it("sends a watched bounty to the webhook where native toasts are unsupported", async () => {
    setPlatform("linux");
    channels.routes = { native: false, webhook: true };
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      cycleAlertMinutesBefore: 0,
      fissureAlerts: [],
      bountyAlerts: [
        {
          id: "safe",
          syndicateKey: "HexSyndicate",
          jobKey: "challenge:VaniaSafeCracker",
          missionType: "Survival",
        },
      ],
    };
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    const board = (expiry: string, challenge: string) => ({
      fissures: [],
      bounties: [
        {
          syndicate: "The Hex",
          syndicateKey: "HexSyndicate",
          expiry,
          jobs: [
            {
              type: "Survival",
              challenge: `/Lotus/Types/Challenges/Vania/${challenge}`,
              challengeDesc: "Crack 3 safes",
              enemyLevels: [95, 100],
            },
          ],
        },
      ],
    });
    vi.spyOn(worldStateParser, "fetchAndParse")
      .mockResolvedValueOnce(board(at(60), "VaniaHighKillHard"))
      .mockResolvedValueOnce(board(at(210), "VaniaSafeCracker"));
    class Unsupported {
      static isSupported() {
        return false;
      }
    }
    const handlers = new Map<string, IpcHandler>();
    worldStateIpc.register({
      ipcMain: { handle: (channel: string, handler: IpcHandler) => handlers.set(channel, handler) },
      Notification: Unsupported,
    });
    const handler = handlers.get(DB_GET_WORLD_STATE) as IpcHandler;
    try {
      await handler(makeAuthorizedEvent());
      worldStateIpc.__test__.expireCache();
      await handler(makeAuthorizedEvent());
    } finally {
      setPlatform(ORIGINAL_PLATFORM);
    }

    expect(channels.webhookSends).toEqual([
      {
        source: "worldState",
        title: "Bounty Alert",
        body: "The Hex: Survival 95-100 - Crack 3 safes",
      },
    ]);
  });

  it("alerts a Perita rule once when Coral opens before live node names load", async () => {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      cycleAlertMinutesBefore: 0,
      bountyAlerts: [],
      fissureAlerts: [
        { id: "harvest", tier: "any", missionType: "Harvest", steelPath: "any", planet: "Perita" },
      ],
    };
    const sent: Array<{ title: string; body: string }> = [];
    worldStateIpc.__test__.setDesktopNotificationSender((title, body) => {
      sent.push({ title, body });
    });
    const coral = (node: string) => ({
      tier: "Omnia",
      missionType: "Harvest",
      node,
      nodeId: "TauNode155",
      expiry: "2026-04-29T12:00:00.000Z",
      isHard: false,
      expired: false,
    });
    vi.spyOn(worldStateParser, "fetchAndParse")
      .mockResolvedValueOnce({ fissures: [] })
      .mockResolvedValueOnce({ fissures: [coral("TauNode155")] })
      .mockResolvedValueOnce({ fissures: [coral("Coral, Perita")] });

    const handler = registerWorldStateHandler();
    await handler(makeAuthorizedEvent());
    worldStateIpc.__test__.expireCache();
    await handler(makeAuthorizedEvent());
    worldStateIpc.__test__.expireCache();
    await handler(makeAuthorizedEvent());

    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toContain("Omnia Harvest");
  });

  it("alerts a planet rule on the parser's 'Node, Planet' labels", async () => {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      cycleAlertMinutesBefore: 0,
      bountyAlerts: [],
      fissureAlerts: [
        { id: "perita", tier: "any", missionType: "any", steelPath: "any", planet: "Perita" },
        { id: "void", tier: "any", missionType: "any", steelPath: "any", planet: "Void" },
      ],
    };
    const sent: Array<{ title: string; body: string }> = [];
    worldStateIpc.__test__.setDesktopNotificationSender((title, body) => {
      sent.push({ title, body });
    });
    const fissure = (id: string, node: string) => ({
      id,
      tier: "Omnia",
      missionType: "Survival",
      node,
      expiry: "2026-04-29T12:00:00.000Z",
      isHard: false,
      expired: false,
    });
    vi.spyOn(worldStateParser, "fetchAndParse")
      .mockResolvedValueOnce({ fissures: [] })
      .mockResolvedValueOnce({
        fissures: [
          fissure("perita", "Basalt, Perita"),
          fissure("void", "Marduk, Void"),
          fissure("fornax", "Assassination, Fornax"),
          fissure("kuva", "Taveuni, Kuva Fortress"),
        ],
      });

    const handler = registerWorldStateHandler();
    await handler(makeAuthorizedEvent());
    worldStateIpc.__test__.expireCache();
    await handler(makeAuthorizedEvent());

    expect(sent.map((n) => n.body)).toEqual([
      "Omnia Survival - Basalt, Perita",
      "Omnia Survival - Marduk, Void",
    ]);
  });

  it("does not re-alert a fissure whose display label changed mid-session", async () => {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      cycleAlertMinutesBefore: 0,
      bountyAlerts: [],
      fissureAlerts: [
        { id: "any", tier: "any", missionType: "any", steelPath: "any", planet: "any" },
      ],
    };
    const sent: Array<{ title: string; body: string }> = [];
    worldStateIpc.__test__.setDesktopNotificationSender((title, body) => {
      sent.push({ title, body });
    });
    const fissure = (node: string, nodeId: string, expiry: string) => ({
      tier: "Axi",
      missionType: "Capture",
      node,
      nodeId,
      expiry,
      isHard: false,
      expired: false,
    });
    vi.spyOn(worldStateParser, "fetchAndParse")
      .mockResolvedValueOnce({
        fissures: [fissure("TauNode155", "TauNode155", "2026-04-29T12:00:00.000Z")],
      })
      .mockResolvedValueOnce({
        fissures: [fissure("Coral, Perita", "TauNode155", "2026-04-29T12:00:00.000Z")],
      })
      .mockResolvedValueOnce({
        fissures: [
          fissure("Coral, Perita", "TauNode155", "2026-04-29T12:00:00.000Z"),
          fissure("Coral, Perita", "TauNode155", "2026-04-29T13:00:00.000Z"),
        ],
      });

    const handler = registerWorldStateHandler();
    await handler(makeAuthorizedEvent());
    worldStateIpc.__test__.expireCache();
    await handler(makeAuthorizedEvent());
    expect(sent.filter((n) => n.title === "Fissure Alert")).toHaveLength(0);

    worldStateIpc.__test__.expireCache();
    await handler(makeAuthorizedEvent());
    const alerts = sent.filter((n) => n.title === "Fissure Alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.body).toContain("Coral, Perita");
  });

  it("fires for a rule saved with the old Extermination wording", async () => {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      cycleAlertMinutesBefore: 0,
      bountyAlerts: [],
      fissureAlerts: [
        {
          id: "legacy-exterminate",
          tier: "any",
          missionType: "Extermination",
          steelPath: "any",
          planet: "any",
        },
        {
          id: "lowercase-spy",
          tier: "any",
          missionType: "spy",
          steelPath: "any",
          planet: "any",
        },
      ],
    };
    const sent: Array<{ title: string; body: string }> = [];
    worldStateIpc.__test__.setDesktopNotificationSender((title, body) => {
      sent.push({ title, body });
    });
    vi.spyOn(worldStateParser, "fetchAndParse")
      .mockResolvedValueOnce({ fissures: [] })
      .mockResolvedValueOnce({
        fissures: [
          {
            tier: "Lith",
            missionType: "Exterminate",
            node: "Gaia (Earth)",
            expiry: "2026-04-29T12:00:00.000Z",
            isHard: false,
            expired: false,
          },
          {
            tier: "Meso",
            missionType: "Spy",
            node: "Ose (Europa)",
            expiry: "2026-04-29T12:00:00.000Z",
            isHard: false,
            expired: false,
          },
          {
            tier: "Neo",
            missionType: "Interception",
            node: "Umbriel (Uranus)",
            expiry: "2026-04-29T12:00:00.000Z",
            isHard: false,
            expired: false,
          },
        ],
      });

    const handler = registerWorldStateHandler();
    await handler(makeAuthorizedEvent());
    worldStateIpc.__test__.expireCache();
    await handler(makeAuthorizedEvent());

    expect(sent.map((s) => s.body)).toEqual([
      expect.stringContaining("Lith Exterminate"),
      expect.stringContaining("Meso Spy"),
    ]);
  });

  it("fires a notification when an enabled cycle changes", async () => {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      cycleAlerts: {
        cetusDay: false,
        cetusNight: true,
        vallisWarm: false,
        vallisCold: false,
        cambionFass: false,
        cambionVome: false,
        duviri: false,
      },
      cycleAlertMinutesBefore: 0,
    } as OverlaySettings;
    const sent: Array<{ title: string; body: string }> = [];
    worldStateIpc.__test__.setDesktopNotificationSender((title, body) => {
      sent.push({ title, body });
    });
    vi.spyOn(worldStateParser, "fetchAndParse")
      .mockResolvedValueOnce({
        fissures: [],
        cetusCycle: { isDay: true, expiry: "2026-04-29T12:00:00.000Z" },
      })
      .mockResolvedValueOnce({
        fissures: [],
        cetusCycle: { isDay: false, expiry: "2026-04-29T16:00:00.000Z" },
      })
      .mockResolvedValueOnce({
        fissures: [],
        cetusCycle: { isDay: true, expiry: "2026-04-29T18:00:00.000Z" },
      });

    const handler = registerWorldStateHandler();
    await handler(makeAuthorizedEvent());
    worldStateIpc.__test__.expireCache();
    await handler(makeAuthorizedEvent());
    worldStateIpc.__test__.expireCache();
    await handler(makeAuthorizedEvent());

    // Only Night is enabled, so Day -> Night notifies and Night -> Day does not.
    expect(sent).toEqual([
      {
        title: "Cetus Cycle",
        body: "Night has begun.",
      },
    ]);
  });

  async function fireCetusCycleChange(
    overrides: Partial<OverlaySettings> = {},
  ): Promise<Array<{ title: string; body: string }>> {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      cycleAlerts: {
        cetusDay: false,
        cetusNight: true,
        vallisWarm: false,
        vallisCold: false,
        cambionFass: false,
        cambionVome: false,
        duviri: false,
      },
      cycleAlertMinutesBefore: 0,
      ...overrides,
    } as OverlaySettings;
    const sent: Array<{ title: string; body: string }> = [];
    worldStateIpc.__test__.setDesktopNotificationSender((title, body) => {
      sent.push({ title, body });
    });
    vi.spyOn(worldStateParser, "fetchAndParse")
      .mockResolvedValueOnce({
        fissures: [],
        cetusCycle: { isDay: true, expiry: "2026-04-29T12:00:00.000Z" },
      })
      .mockResolvedValueOnce({
        fissures: [],
        cetusCycle: { isDay: false, expiry: "2026-04-29T16:00:00.000Z" },
      });

    const handler = registerWorldStateHandler();
    await handler(makeAuthorizedEvent());
    worldStateIpc.__test__.expireCache();
    await handler(makeAuthorizedEvent());
    return sent;
  }

  it("still reaches the webhook when the legacy notification switch is off", async () => {
    channels.routes = { native: true, webhook: true };
    const sent = await fireCetusCycleChange({ worldNotificationsEnabled: false });

    expect(sent).toEqual([]);
    expect(channels.webhookSends).toEqual([
      { source: "worldState", title: "Cetus Cycle", body: "Night has begun." },
    ]);
  });

  it("sends only the toast when the webhook route is off", async () => {
    channels.routes = { native: true, webhook: false };
    const sent = await fireCetusCycleChange({ worldNotificationsEnabled: true });

    expect(sent).toEqual([{ title: "Cetus Cycle", body: "Night has begun." }]);
    expect(channels.webhookSends).toEqual([]);
  });

  it("shares an in-flight refresh between callers", async () => {
    let resolveFetch!: (value: Record<string, unknown>) => void;
    const pendingFetch = new Promise<Record<string, unknown>>((resolve) => {
      resolveFetch = resolve;
    });
    const fetch = vi.spyOn(worldStateParser, "fetchAndParse").mockReturnValue(pendingFetch);
    const handler = registerWorldStateHandler();

    const first = handler(makeAuthorizedEvent());
    const second = handler(makeAuthorizedEvent());

    expect(fetch).toHaveBeenCalledTimes(1);
    resolveFetch({ fissures: [] });
    await expect(Promise.all([first, second])).resolves.toEqual([
      { fissures: [] },
      { fissures: [] },
    ]);
  });

  it("notifies both routes about cycles without a main window or renderer polling", async () => {
    ctx.mainWindow = null;
    ctx.overlaySettings = {
      ...ctx.overlaySettings,
      cycleAlerts: {
        cetusDay: false,
        cetusNight: false,
        vallisWarm: true,
        vallisCold: false,
        cambionFass: false,
        cambionVome: false,
        duviri: false,
      },
      cycleAlertMinutesBefore: 3,
    };
    channels.routes = { native: true, webhook: true };
    const sent: Array<{ title: string; body: string }> = [];
    worldStateIpc.__test__.setDesktopNotificationSender((title, body) =>
      sent.push({ title, body }),
    );
    const expiry = Date.now() + 4 * 60_000;
    vi.spyOn(worldStateParser, "fetchAndParse").mockImplementation(async () => ({
      vallisCycle: {
        isWarm: Date.now() >= expiry,
        expiry: new Date(Date.now() >= expiry ? expiry + 30 * 60_000 : expiry).toISOString(),
      },
    }));

    registerWorldStateHandler();
    await vi.advanceTimersByTimeAsync(75_000);
    expect(sent).toEqual([{ title: "Vallis Cycle", body: "Warm in ~3 mins." }]);
    await vi.advanceTimersByTimeAsync(165_000);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ title: "Orb Vallis Cycle", body: "Warm cycle has begun." });
    expect(channels.webhookSends.map(({ title, body }) => ({ title, body }))).toEqual(sent);
  });

  it("notifies on both rotations when both state bells are enabled and respects pre-cycle lead filtering", async () => {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      cycleAlerts: {
        cetusDay: true,
        cetusNight: true,
        vallisWarm: false,
        vallisCold: false,
        cambionFass: false,
        cambionVome: false,
        duviri: false,
      },
      cycleAlertMinutesBefore: 3,
    } as OverlaySettings;
    const sent: Array<{ title: string; body: string }> = [];
    worldStateIpc.__test__.setDesktopNotificationSender((title, body) =>
      sent.push({ title, body }),
    );
    const soon = new Date(Date.now() + 2 * 60_000).toISOString();
    vi.spyOn(worldStateParser, "fetchAndParse")
      .mockResolvedValueOnce({
        fissures: [],
        cetusCycle: { isDay: true, expiry: soon },
      })
      .mockResolvedValueOnce({
        fissures: [],
        cetusCycle: { isDay: false, expiry: "2026-04-29T16:00:00.000Z" },
      })
      .mockResolvedValueOnce({
        fissures: [],
        cetusCycle: { isDay: true, expiry: "2026-04-29T18:00:00.000Z" },
      });

    const handler = registerWorldStateHandler();
    await handler(makeAuthorizedEvent());
    worldStateIpc.__test__.expireCache();
    await handler(makeAuthorizedEvent());
    worldStateIpc.__test__.expireCache();
    await handler(makeAuthorizedEvent());

    expect(sent).toEqual([
      { title: "Cetus Cycle", body: "Night in ~2 mins." },
      { title: "Cetus Cycle", body: "Night has begun." },
      { title: "Cetus Cycle", body: "Day has begun." },
    ]);
  });
});

describe("windows toast audio and lifetime", () => {
  let written: Array<{ path: string; data: string }> = [];
  let soundSends: string[] = [];
  let soundPayloads: unknown[] = [];

  function attachMainWindow(destroyed = false): void {
    ctx.mainWindow = {
      isDestroyed: () => destroyed,
      webContents: {
        id: 101,
        // The same window also receives history pushes; only the sound matters here.
        send: (channel: string, payload: unknown) => {
          if (channel === NOTIFICATION_SOUND_PLAY) {
            soundSends.push(channel);
            soundPayloads.push(payload);
          }
        },
      },
    } as unknown as BrowserWindow;
  }

  type ExecCallback = (err: Error | null) => void;
  type FakeChild = { kill: ReturnType<typeof vi.fn> };
  type Launch = { args: string[]; timeout: number; done: ExecCallback; child: FakeChild };

  // The show process is spawned, not exec'd: a child that emits exit/error like the real one.
  type SpawnedChild = EventEmitter & {
    kill: ReturnType<typeof vi.fn>;
    unref: ReturnType<typeof vi.fn>;
  };
  type ShowLaunch = {
    args: string[];
    options: { windowsHide?: boolean; detached?: boolean; stdio?: unknown };
    child: SpawnedChild;
    /** Ends the process the way Windows would: a code, or a signal when it was killed. */
    exit: (code: number | null, signal?: string) => void;
  };

  let launches: Launch[] = [];
  let showSpawns: ShowLaunch[] = [];
  let showSpawnError: Error | null = null;

  function sweepLaunches(): Launch[] {
    return launches.filter((l) => l.args.includes("-Command"));
  }

  function showLaunches(): ShowLaunch[] {
    return showSpawns;
  }

  function removeLaunches(): Launch[] {
    return launches.filter((l) => l.args.some((a) => a.includes("wfc-toast-remove-")));
  }

  function showScript(index = 0): string {
    const entry = written.filter((w) => w.path.includes("wfc-toast-show-"))[index];
    expect(entry).toBeDefined();
    return entry?.data ?? "";
  }

  // The startup sweep holds toasts back until it finishes; most tests want it done.
  function registerWithQuitHook(finishSweep = true): () => void {
    let listener: (() => void) | null = null;
    worldStateIpc.register({
      ipcMain: { handle: () => {} },
      Notification: MockNotification,
      app: {
        on: (event: string, fn: () => void) => {
          if (event === "before-quit") listener = fn;
        },
      },
    });
    expect(listener).toBeTypeOf("function");
    if (finishSweep) sweepLaunches()[0]?.done(null);
    return listener as unknown as () => void;
  }

  function toastXml(index = 0): string {
    const entry = written.filter((w) => w.path.endsWith(".xml"))[index];
    expect(entry).toBeDefined();
    return entry?.data ?? "";
  }

  function execFileArgs(): string[][] {
    return vi.mocked(execFile).mock.calls.map((call) => (call[1] as unknown as string[]) ?? []);
  }

  // Only the quit-time RemoveGroup spawns; the per-toast show spawns are showLaunches().
  function spawnArgs(): string[][] {
    return vi
      .mocked(spawn)
      .mock.calls.map((call) => (call[1] as unknown as string[]) ?? [])
      .filter((args) => args.includes("-Command"));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    setPlatform("win32");
    written = [];
    soundSends = [];
    soundPayloads = [];
    attachMainWindow();
    ctx.overlaySettings = { ...OVERLAY_SETTINGS_DEFAULTS } as OverlaySettings;
    // register() arms a 3s startup seed; advancing timers here must not hit the network.
    vi.spyOn(worldStateParser, "fetchAndParse").mockResolvedValue({ fissures: [] });
    launches = [];
    warned.length = 0;
    // A launch's callback runs only when a test says so, like a process that is still alive.
    vi.mocked(execFile).mockReset();
    vi.mocked(execFile).mockImplementation(((
      _file: string,
      args: string[],
      options: { timeout?: number },
      done: ExecCallback,
    ) => {
      const child: FakeChild = { kill: vi.fn() };
      launches.push({ args, timeout: options.timeout ?? 0, done, child });
      return child;
    }) as unknown as typeof execFile);
    showSpawns = [];
    showSpawnError = null;
    vi.mocked(spawn).mockReset();
    vi.mocked(spawn).mockImplementation(((
      _file: string,
      args: string[],
      options: ShowLaunch["options"],
    ) => {
      const child = Object.assign(new EventEmitter(), {
        kill: vi.fn(),
        unref: vi.fn(),
      }) as SpawnedChild;
      if (args.includes("-File")) {
        if (showSpawnError) throw showSpawnError;
        showSpawns.push({
          args,
          options,
          child,
          exit: (code, signal) => child.emit("exit", code, signal ?? null),
        });
      }
      return child;
    }) as unknown as typeof spawn);
    vi.spyOn(fs, "writeFileSync").mockImplementation(((filePath: string, data: string) => {
      written.push({ path: String(filePath), data: String(data) });
    }) as unknown as typeof fs.writeFileSync);
  });

  afterEach(() => {
    worldStateIpc.__test__.reset();
    setPlatform(ORIGINAL_PLATFORM);
    ctx.mainWindow = null;
    ctx.overlaySettings = { ...OVERLAY_SETTINGS_DEFAULTS } as OverlaySettings;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps a trade partner's name out of the log", () => {
    logged.length = 0;
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw(
      "Trade complete",
      "Ash Prime Set with Someone",
      "trade",
    );

    expect(logged.join("\n")).not.toContain("Someone");
    expect(logged.some((line) => line.includes("Trade complete"))).toBe(true);
  });

  it("keeps the title and body out of the log when asked to withhold the text", () => {
    logged.length = 0;
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("Secret Name", "Secret notes", "world", {
      withholdText: true,
    });

    const log = logged.join("\n");
    expect(log).not.toContain("Secret");
    expect(log).toContain("(text withheld)");
    expect(log).toContain("world notification");
  });

  it("still logs the text of a world notification", () => {
    logged.length = 0;
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("Cetus", "Night in 5 minutes", "world");

    expect(logged.some((line) => line.includes("Night in 5 minutes"))).toBe(true);
  });

  it("keeps the toast silent and asks the renderer for the sound", () => {
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    const xml = toastXml();
    expect(xml).toContain('scenario="alarm"');
    expect(xml).toContain('<action activationType="system" arguments="dismiss" content=""/>');
    expect(xml).toContain('<audio silent="true"/>');
    expect(xml).not.toContain("ms-winsoundevent");
    expect(soundSends).toEqual([NOTIFICATION_SOUND_PLAY]);
    expect(execFileArgs().some((args) => args.join(" ").includes("SoundPlayer"))).toBe(false);
  });

  it("preserves fullscreen toast delivery with custom volume, including zero", () => {
    ctx.overlaySettings.notificationSoundVolume = 0.35;
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Quiet sound");
    expect(soundPayloads[0]).toEqual({ volume: 0.35, revision: null });
    expect(toastXml()).toContain('scenario="alarm"');
    expect(toastXml()).toContain('<audio silent="true"/>');
    vi.advanceTimersByTime(3000);
    ctx.overlaySettings.notificationSoundVolume = 0;
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Muted sound");
    expect(soundPayloads[1]).toEqual({ volume: 0, revision: null });
    expect(toastXml(1)).toContain('scenario="alarm"');
  });

  it("uses app audio on Linux without a second native sound", () => {
    setPlatform("linux");
    const options: unknown[] = [];
    class NativeNotification {
      static isSupported() {
        return true;
      }
      constructor(value: unknown) {
        options.push(value);
      }
      on() {}
      show() {}
    }
    worldStateIpc.register({ ipcMain: { handle: () => {} }, Notification: NativeNotification });
    ctx.overlaySettings.notificationSoundUsesSystem = true;
    ctx.overlaySettings.notificationSoundVolume = 0.2;
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Linux sound");
    expect(options).toEqual([{ title: "WFHelper", body: "Linux sound", silent: true }]);
    expect(soundPayloads).toEqual([{ volume: 0.2, revision: null }]);
  });

  it("hands the sound to Windows when the system sound is chosen", () => {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      notificationSoundUsesSystem: true,
    } as OverlaySettings;
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    // alarm defaults to looping, which plays a ringtone over this sound.
    expect(toastXml()).toContain(
      '<audio src="ms-winsoundevent:Notification.Default" loop="false"/>',
    );
    expect(toastXml()).toContain('scenario="alarm"');
    expect(soundSends).toEqual([]);
  });

  it("stays silent when the sound is off, whichever source is chosen", () => {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      notificationSoundUsesSystem: true,
      notificationSoundEnabled: false,
    } as OverlaySettings;
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    expect(toastXml()).toContain('<audio silent="true"/>');
    expect(soundSends).toEqual([]);
  });

  it("plays nothing when the notification sound is disabled", () => {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      notificationSoundEnabled: false,
    } as OverlaySettings;
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    expect(toastXml()).toContain('<audio silent="true"/>');
    expect(soundSends).toEqual([]);
  });

  it("sounds once per burst of toasts", () => {
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "First", "app");
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Second", "app");

    expect(toastXml(0)).toContain('<audio silent="true"/>');
    expect(toastXml(1)).toContain('<audio silent="true"/>');
    expect(soundSends).toEqual([NOTIFICATION_SOUND_PLAY]);
  });

  it("sounds again once the burst window has passed", () => {
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "First", "app");
    vi.advanceTimersByTime(3_000);
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Second", "app");

    expect(soundSends).toEqual([NOTIFICATION_SOUND_PLAY, NOTIFICATION_SOUND_PLAY]);
  });

  it("still shows the toast when there is no renderer to play the sound", () => {
    ctx.mainWindow = null;
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    expect(toastXml()).toContain('<audio silent="true"/>');
    expect(soundSends).toEqual([]);
  });

  it("does not push the sound to a destroyed window", () => {
    attachMainWindow(true);
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    expect(toastXml()).toContain('<audio silent="true"/>');
    expect(soundSends).toEqual([]);
  });

  it("pulls an outstanding toast when the app quits", () => {
    const onQuit = registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    onQuit();

    expect(spawnArgs()).toHaveLength(1);
    expect(spawnArgs()[0]?.join(" ")).toContain("History.RemoveGroup('wfc', 'com.wfhelper.app')");
  });

  it("spawns the quit cleanup attached and hidden, not detached", () => {
    const onQuit = registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    onQuit();

    const call = vi
      .mocked(spawn)
      .mock.calls.find((c) => ((c[1] as string[]) ?? []).includes("-Command"));
    const options = call?.[2] as { detached?: boolean; windowsHide?: boolean; stdio?: unknown };
    expect(options.detached).not.toBe(true);
    expect(options.windowsHide).toBe(true);
    expect(options.stdio).toBe("ignore");
  });

  it("does not shell out on quit when no toast is outstanding", () => {
    const onQuit = registerWithQuitHook();
    onQuit();
    expect(spawnArgs()).toHaveLength(0);
  });

  it("stops tracking a toast once its own process has removed it", () => {
    const onQuit = registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    showLaunches()[0]?.exit(0);

    expect(removeLaunches()).toHaveLength(0);
    onQuit();
    expect(spawnArgs()).toHaveLength(0);
  });

  it("removes the toast in the process that shows it, never from a separate timer", () => {
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    // The show process is still running (cold PowerShell start), far past the dismiss delay.
    vi.advanceTimersByTime(60_000);

    expect(showLaunches()).toHaveLength(1);
    expect(removeLaunches()).toHaveLength(0);
    expect(written.some((w) => w.path.includes("wfc-toast-remove-"))).toBe(false);

    const script = showScript();
    const shown = script.indexOf(".Show(");
    const slept = script.indexOf("Start-Sleep -Milliseconds $DismissMs");
    const removed = script.indexOf("History.Remove($Tag, $Group, $AppId)");
    expect(shown).toBeGreaterThan(-1);
    expect(slept).toBeGreaterThan(shown);
    expect(removed).toBeGreaterThan(slept);
    // A failed show or remove must exit non-zero so main retries the remove.
    expect(script.indexOf("$ErrorActionPreference = 'Stop'")).toBeGreaterThan(-1);
    expect(script.indexOf("$ErrorActionPreference = 'Stop'")).toBeLessThan(shown);

    // The dismiss delay is a script argument.
    expect(showLaunches()[0]?.args.at(-1)).toBe("5000");
  });

  it("gives the show process its dismiss delay plus headroom before killing it", () => {
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");
    const launch = showLaunches()[0];

    vi.advanceTimersByTime(5_000 + 15_000 - 1);
    expect(launch?.child.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(launch?.child.kill).toHaveBeenCalledTimes(1);
  });

  it("uses the configured dismiss delay for the sleep and the process timeout", () => {
    ctx.overlaySettings = {
      ...OVERLAY_SETTINGS_DEFAULTS,
      windowsNotificationSeconds: 12,
    } as OverlaySettings;
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    const launch = showLaunches()[0];
    expect(launch?.args.at(-1)).toBe("12000");
    vi.advanceTimersByTime(12_000 + 15_000 - 1);
    expect(launch?.child.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(launch?.child.kill).toHaveBeenCalledTimes(1);
  });

  it("spawns the show process attached and hidden, and keeps its handle", () => {
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    const launch = showLaunches()[0];
    expect(showLaunches()).toHaveLength(1);
    // DETACHED_PROCESS leaves PowerShell without a console, and it exits without running.
    expect(launch?.options.detached).not.toBe(true);
    expect(launch?.options.windowsHide).toBe(true);
    // Output is not read, and the process may outlive main, so no pipes.
    expect(launch?.options.stdio).toBe("ignore");
    // Not unref'd: its exit must still reach main while main is alive.
    expect(launch?.child.unref).not.toHaveBeenCalled();
  });

  it("kills a show process that outlives its timeout, then retries the remove once it exits", () => {
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");
    const launch = showLaunches()[0];

    vi.advanceTimersByTime(5_000 + 15_000);
    expect(launch?.child.kill).toHaveBeenCalledTimes(1);
    // Killing it is not the end: the retry waits for the process to be gone.
    expect(removeLaunches()).toHaveLength(0);

    launch?.exit(null, "SIGTERM");
    expect(removeLaunches()).toHaveLength(1);
    expect(warned.some((line) => line.includes("timed out"))).toBe(true);

    // A late duplicate event must not start a second retry.
    launch?.exit(null, "SIGTERM");
    vi.advanceTimersByTime(60_000);
    expect(removeLaunches()).toHaveLength(1);
  });

  it("does not kill a show process that exited in time", () => {
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");
    const launch = showLaunches()[0];

    launch?.exit(0);
    vi.advanceTimersByTime(60_000);

    expect(launch?.child.kill).not.toHaveBeenCalled();
    expect(removeLaunches()).toHaveLength(0);
  });

  it("retries the remove and cleans up the temp files when the show process cannot start", () => {
    const unlinked: string[] = [];
    vi.spyOn(fs, "unlink").mockImplementation(((filePath: string) => {
      unlinked.push(String(filePath));
    }) as unknown as typeof fs.unlink);
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");
    const launch = showLaunches()[0];

    launch?.child.emit("error", new Error("spawn powershell.exe ENOENT"));

    expect(removeLaunches()).toHaveLength(1);
    expect(unlinked.some((f) => f.endsWith(".xml"))).toBe(true);
    expect(unlinked.some((f) => f.includes("wfc-toast-show-"))).toBe(true);
    expect(warned.some((line) => line.includes("ENOENT"))).toBe(true);
  });

  it("takes the same failure path when spawn throws, and tracks no child", () => {
    const onQuit = registerWithQuitHook();
    showSpawnError = new Error("spawn EPERM");
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    expect(showLaunches()).toHaveLength(0);
    expect(removeLaunches()).toHaveLength(1);
    expect(warned.some((line) => line.includes("EPERM"))).toBe(true);

    // The failed toast is still outstanding for the quit-time group removal; nothing to kill.
    expect(() => onQuit()).not.toThrow();
    expect(spawnArgs()).toHaveLength(1);
  });

  it("sets an expiry past the dismiss delay as an Action Center backstop", () => {
    registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    const script = showScript();
    // Guarded, so a backstop that throws under 'Stop' cannot cost the toast itself.
    expect(script).toContain(
      "try { $t.ExpirationTime = [DateTimeOffset]::Now.AddMilliseconds($DismissMs + 3000) } catch {}",
    );
    expect(script.indexOf("ExpirationTime")).toBeLessThan(script.indexOf(".Show("));
  });

  it("retries the remove when the toast process fails, once more after a second failure, then stops", () => {
    const onQuit = registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    showLaunches()[0]?.exit(1);
    expect(removeLaunches()).toHaveLength(1);
    const first = removeLaunches()[0];
    expect(first?.args.join(" ")).toContain("com.wfhelper.app");

    first?.done(new Error("remove failed"));
    // A short pause between attempts, not an immediate relaunch.
    expect(removeLaunches()).toHaveLength(1);
    vi.advanceTimersByTime(1_000);
    expect(removeLaunches()).toHaveLength(2);

    removeLaunches()[1]?.done(new Error("remove failed again"));
    vi.advanceTimersByTime(60_000);
    expect(removeLaunches()).toHaveLength(2);
    expect(warned.some((line) => line.includes("remove failed"))).toBe(true);

    // Still outstanding, so quit's group removal pulls it.
    onQuit();
    expect(spawnArgs()).toHaveLength(1);
  });

  it("stops retrying once a remove succeeds", () => {
    const onQuit = registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");

    showLaunches()[0]?.exit(1);
    removeLaunches()[0]?.done(null);
    vi.advanceTimersByTime(60_000);

    expect(removeLaunches()).toHaveLength(1);
    onQuit();
    expect(spawnArgs()).toHaveLength(0);
  });

  it("runs the startup sweep once at register on Windows", () => {
    registerWithQuitHook(false);

    expect(sweepLaunches()).toHaveLength(1);
    expect(sweepLaunches()[0]?.args.join(" ")).toContain(
      "History.RemoveGroup('wfc', 'com.wfhelper.app')",
    );
    // A second register is a no-op and must not sweep again.
    worldStateIpc.register({ ipcMain: { handle: () => {} }, Notification: MockNotification });
    expect(sweepLaunches()).toHaveLength(1);
  });

  it("skips the startup sweep off Windows", () => {
    setPlatform("linux");
    worldStateIpc.register({ ipcMain: { handle: () => {} }, Notification: MockNotification });
    expect(launches).toHaveLength(0);
  });

  it("only logs a failed startup sweep", () => {
    registerWithQuitHook(false);
    expect(() => sweepLaunches()[0]?.done(new Error("sweep failed"))).not.toThrow();
    expect(warned.some((line) => line.includes("startup sweep failed"))).toBe(true);

    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Test notification", "app");
    expect(showLaunches()).toHaveLength(1);
  });

  it("holds a toast until the startup sweep has finished", () => {
    registerWithQuitHook(false);
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Early", "app");
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Earlier still", "app");
    vi.advanceTimersByTime(30_000);
    expect(showLaunches()).toHaveLength(0);

    sweepLaunches()[0]?.done(null);
    expect(showLaunches()).toHaveLength(2);

    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Late", "app");
    expect(showLaunches()).toHaveLength(3);
  });

  it("drops a toast still waiting on the sweep when the app quits", () => {
    const onQuit = registerWithQuitHook(false);
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Early", "app");

    onQuit();
    sweepLaunches()[0]?.done(null);

    expect(showLaunches()).toHaveLength(0);
    expect(spawnArgs()).toHaveLength(1);
  });

  it("kills a toast process still sleeping on quit, then pulls the group", () => {
    const onQuit = registerWithQuitHook();
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "First", "app");
    worldStateIpc.sendDesktopNotificationRaw("WFHelper", "Second", "app");
    const [first, second] = showLaunches();
    first?.child.kill.mockImplementation(() => {
      throw new Error("already gone");
    });

    expect(() => onQuit()).not.toThrow();

    expect(first?.child.kill).toHaveBeenCalledTimes(1);
    expect(second?.child.kill).toHaveBeenCalledTimes(1);
    expect(spawnArgs()).toHaveLength(1);
    expect(spawnArgs()[0]?.join(" ")).toContain("History.RemoveGroup('wfc', 'com.wfhelper.app')");

    // The killed processes report an error; that must not start a remove after quit.
    first?.exit(null, "SIGTERM");
    second?.exit(null, "SIGTERM");
    vi.advanceTimersByTime(60_000);
    expect(removeLaunches()).toHaveLength(0);
  });

  it("runs the interactive Windows toast script and invokes onClick on activation exit code", () => {
    registerWithQuitHook();
    const onClick = vi.fn();
    worldStateIpc.sendDesktopNotificationRaw("Riven: Torid", "15p", "app", { onClick });

    const script = written.find((w) => w.path.includes("wfc-toast-show-interactive-"))?.data;
    expect(script).toBeTruthy();
    expect(script).toContain("add_Activated");
    expect(script).toContain("ManualResetEventSlim");
    expect(script).toContain("exit 42");

    const launch = showLaunches()[0];
    launch?.exit(42);

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(removeLaunches()).toHaveLength(0);
  });

  it("reports a click even when removing the interactive toast failed, and retries the removal", () => {
    registerWithQuitHook();
    const onClick = vi.fn();
    worldStateIpc.sendDesktopNotificationRaw("Riven: Torid", "15p", "app", { onClick });

    const script = written.find((w) => w.path.includes("wfc-toast-show-interactive-"))?.data;
    expect(script).toContain("exit 43");

    showLaunches()[0]?.exit(43);

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(removeLaunches()).toHaveLength(1);
  });

  it("does not invoke onClick when an interactive Windows toast expires normally", () => {
    registerWithQuitHook();
    const onClick = vi.fn();
    worldStateIpc.sendDesktopNotificationRaw("Riven: Torid", "15p", "app", { onClick });

    showLaunches()[0]?.exit(0);

    expect(onClick).not.toHaveBeenCalled();
    expect(removeLaunches()).toHaveLength(0);
  });

  it("wires the click event on non-Windows Electron notifications", () => {
    setPlatform("linux");
    const listeners = new Map<string, () => void>();
    class ClickableNotification {
      static isSupported() {
        return true;
      }
      on(event: string, cb: () => void) {
        listeners.set(event, cb);
      }
      show() {}
      close() {}
    }
    worldStateIpc.register({
      ipcMain: { handle: () => {} },
      Notification: ClickableNotification as unknown as typeof import("electron").Notification,
    });
    const onClick = vi.fn();
    worldStateIpc.sendDesktopNotificationRaw("Riven: Torid", "15p", "app", { onClick });

    listeners.get("click")?.();
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
