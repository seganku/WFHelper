import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  MARKET_ALERTS_FOCUS_HIT,
  MARKET_ALERTS_IMPORT,
  MARKET_ALERTS_SAVE,
} from "../../config/shared/ipcChannels";
import type { MarketAlertHit } from "../../config/shared/marketAlertTypes";

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const h = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  assertMainRendererSender: vi.fn(),
  warn: vi.fn(),
  saveMarketAlertRule: vi.fn(),
  importMarketAlertRules: vi.fn(),
  getWeaponDisposition: vi.fn(),
  getRivenFamilySlug: vi.fn(),
  isRivenWeaponSlug: vi.fn(),
  getCachedRivenWeaponName: vi.fn(),
  initMarketAlerts: vi.fn(),
  addInventoryListener: vi.fn(),
  lookupBySlug: vi.fn(),
  sendDesktopNotificationRaw: vi.fn(),
  writeText: vi.fn(),
  window: {
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    webContents: { send: vi.fn() },
  },
  context: {
    mainWindow: null as unknown,
    currentInventoryData: null as Record<string, unknown> | null,
    overlaySettings: { marketAlertClickAction: "open" as "open" | "copy" },
  },
}));

vi.mock("electron", () => ({ clipboard: { writeText: h.writeText } }));

vi.mock("../../ipc/ipcSecurity", () => ({
  assertMainRendererSender: h.assertMainRendererSender,
  handleAuthorized: (channel: string, _guard: unknown, handler: Handler) => {
    h.handlers.set(channel, handler);
  },
}));

vi.mock("../../ipc/context", () => ({ default: h.context }));
vi.mock("../../ipc/worldStateIpc", () => ({
  sendDesktopNotificationRaw: h.sendDesktopNotificationRaw,
}));
vi.mock("../../ipc/inventoryIpc", () => ({ addInventoryListener: h.addInventoryListener }));

vi.mock("../../services/logger", () => ({
  withScope: () => ({ info: vi.fn(), warn: h.warn, error: vi.fn(), debug: vi.fn() }),
}));

vi.mock("../../services/marketAlerts", () => ({
  initMarketAlerts: h.initMarketAlerts,
  listMarketAlertRules: vi.fn(),
  saveMarketAlertRule: h.saveMarketAlertRule,
  deleteMarketAlertRule: vi.fn(),
  setMarketAlertRuleEnabled: vi.fn(),
  getMarketAlertHits: vi.fn(),
  clearMarketAlertHits: vi.fn(),
  getMarketAlertEngineStatus: vi.fn(),
  testFireMarketAlertRule: vi.fn(),
  exportMarketAlertRules: vi.fn(),
  importMarketAlertRules: h.importMarketAlertRules,
}));

vi.mock("../../services/rivenData", () => ({
  getWeaponDisposition: h.getWeaponDisposition,
  getRivenFamilySlug: h.getRivenFamilySlug,
}));

vi.mock("../../services/wfmCatalog", () => ({ lookupBySlug: h.lookupBySlug }));
vi.mock("../../services/wfmSession", () => ({ getInGameName: vi.fn(() => null) }));
vi.mock("../../services/wfmRivenItems", () => ({
  isRivenWeaponSlug: h.isRivenWeaponSlug,
  getCachedRivenWeaponName: h.getCachedRivenWeaponName,
  resolveRivenMarketSlug: h.getRivenFamilySlug,
}));

async function register(): Promise<void> {
  h.handlers.clear();
  vi.resetModules();
  const module = await import("../../ipc/marketAlertsIpc");
  module.register();
}

function call(channel: string, ...args: unknown[]): unknown {
  const handler = h.handlers.get(channel);
  expect(handler).toBeTypeOf("function");
  return (handler as Handler)({}, ...args);
}

function savePayload(weaponName: string): unknown {
  return {
    rule: {
      name: "Crit Rubico",
      kind: "riven",
      cooldownMinutes: 60,
      riven: { weaponUrlName: "x", requirePositive: ["critical_chance"] },
    },
    binding: { native: true },
    weaponName,
  };
}

beforeEach(async () => {
  h.context.currentInventoryData = null;
  h.context.mainWindow = h.window;
  h.context.overlaySettings.marketAlertClickAction = "open";
  h.sendDesktopNotificationRaw.mockReset();
  h.writeText.mockReset();
  h.window.isMinimized.mockReset().mockReturnValue(false);
  h.window.restore.mockReset();
  h.window.show.mockReset();
  h.window.focus.mockReset();
  h.window.webContents.send.mockReset();
  h.initMarketAlerts.mockClear();
  h.addInventoryListener.mockClear();
  h.lookupBySlug.mockReset();
  h.warn.mockReset();
  h.saveMarketAlertRule.mockReset().mockReturnValue({ ok: true, rule: { id: "rule-1" } });
  h.importMarketAlertRules.mockReset().mockReturnValue({ ok: true, added: 1 });
  h.getWeaponDisposition.mockReset().mockReturnValue(1.0);
  h.getRivenFamilySlug.mockReset().mockReturnValue("rubico");
  h.isRivenWeaponSlug.mockReset().mockResolvedValue(true);
  h.getCachedRivenWeaponName.mockReset().mockReturnValue(null);
  await register();
});

describe("marketAlertsIpc save", () => {
  it("stops using live ownership after inventory disconnect, including pending lookups", async () => {
    const inventory = { MiscItems: [{ ItemType: "/item", ItemCount: 7 }] };
    h.context.currentInventoryData = inventory;
    h.addInventoryListener.mock.calls[0]![0](inventory);
    const live = h.initMarketAlerts.mock.calls[0]![0].getLiveOwnedCount as (
      slug: string,
    ) => Promise<number | null>;
    h.lookupBySlug.mockResolvedValue({ gameRef: "/item" });
    expect(await live("item")).toBe(7);
    const pending = live("item");
    h.context.currentInventoryData = null;
    expect(await pending).toBeNull();
    expect(await live("item")).toBeNull();
  });

  it("stores the resolved slug when WFM lists a riven market", async () => {
    const result = await call(MARKET_ALERTS_SAVE, savePayload("Rubico"));

    expect(result).toEqual({ ok: true, rule: { id: "rule-1" } });
    expect(h.isRivenWeaponSlug).toHaveBeenCalledWith("rubico");
    const saved = h.saveMarketAlertRule.mock.calls[0][0] as {
      riven: { weaponUrlName: string };
    };
    expect(saved.riven.weaponUrlName).toBe("rubico");
  });

  it("rejects a weapon with a disposition but no riven market", async () => {
    h.getRivenFamilySlug.mockReturnValue("archwing_agkuza");
    h.isRivenWeaponSlug.mockResolvedValue(false);

    const result = await call(MARKET_ALERTS_SAVE, savePayload("Agkuza"));

    expect(result).toEqual({ ok: false, error: "no riven market" });
    expect(h.saveMarketAlertRule).not.toHaveBeenCalled();
  });

  it("saves and warns when the riven item list is unavailable", async () => {
    h.isRivenWeaponSlug.mockResolvedValue(null);

    const result = await call(MARKET_ALERTS_SAVE, savePayload("Rubico"));

    expect(result).toEqual({ ok: true, rule: { id: "rule-1" } });
    expect(h.saveMarketAlertRule).toHaveBeenCalledTimes(1);
    expect(h.warn).toHaveBeenCalledTimes(1);
  });

  it("saves a weapon only warframe.market knows", async () => {
    h.getWeaponDisposition.mockReturnValue(null);
    h.getRivenFamilySlug.mockReturnValue("vondar");
    h.getCachedRivenWeaponName.mockReturnValue("Vondar");

    const result = await call(MARKET_ALERTS_SAVE, savePayload("Vondar"));

    expect(result).toEqual({ ok: true, rule: { id: "rule-1" } });
    expect(h.isRivenWeaponSlug).toHaveBeenCalledWith("vondar");
  });

  it("keeps rejecting a weapon the catalog cannot resolve", async () => {
    h.getWeaponDisposition.mockReturnValue(null);

    const result = await call(MARKET_ALERTS_SAVE, savePayload("Nonexistent"));

    expect(result).toEqual({ ok: false, error: "unknown weapon" });
    expect(h.isRivenWeaponSlug).not.toHaveBeenCalled();
  });

  it("does not check the riven market for an item rule", async () => {
    const payload = {
      rule: {
        name: "Cheap Set",
        kind: "item",
        cooldownMinutes: 60,
        item: { itemUrlName: "nekros_prime_set", side: "sell", maxPlatinum: 50 },
      },
      ownedCount: 2,
    };

    await call(MARKET_ALERTS_SAVE, payload);

    expect(h.isRivenWeaponSlug).not.toHaveBeenCalled();
    expect(h.saveMarketAlertRule).toHaveBeenCalledWith(payload.rule, undefined, 2);
  });

  it("imports without touching the riven item list", async () => {
    const text = JSON.stringify({ schema: 1, rules: [] });

    const result = await call(MARKET_ALERTS_IMPORT, text);

    expect(result).toEqual({ ok: true, added: 1 });
    expect(h.isRivenWeaponSlug).not.toHaveBeenCalled();
  });
});

describe("marketAlertsIpc notification click", () => {
  function hitWith(overrides: Partial<MarketAlertHit> = {}): MarketAlertHit {
    return {
      id: "hit-1",
      ruleId: "rule-1",
      ruleName: "Rubico",
      at: "2026-12-18T00:00:00.000Z",
      kind: "riven",
      title: "Riven: Rubico",
      detail: "100p",
      url: "https://warframe.market/auction/a",
      platinum: 100,
      whisper: '/w Seller Hi! I want to buy: "Rubico Crita" for 100 platinum.',
      ...overrides,
    };
  }

  /** Delivers a hit the way the engine does and returns the click handler main wired up. */
  function clickHandlerFor(hit: MarketAlertHit | undefined): (() => void) | undefined {
    const deps = h.initMarketAlerts.mock.calls[0]![0] as {
      deliverNative: (title: string, body: string, hit?: MarketAlertHit) => void;
    };
    deps.deliverNative("Riven", "body", hit);
    expect(h.sendDesktopNotificationRaw).toHaveBeenCalledTimes(1);
    const options = h.sendDesktopNotificationRaw.mock.calls[0]![3] as
      | { onClick?: () => void }
      | undefined;
    return options?.onClick;
  }

  function expectFocused(id: string): void {
    expect(h.window.show).toHaveBeenCalledTimes(1);
    expect(h.window.focus).toHaveBeenCalledTimes(1);
    expect(h.window.webContents.send).toHaveBeenCalledWith(MARKET_ALERTS_FOCUS_HIT, id);
  }

  it("opens the hit: restores a minimized window, shows, focuses and sends the hit id", () => {
    h.window.isMinimized.mockReturnValue(true);

    clickHandlerFor(hitWith())?.();

    expect(h.window.restore).toHaveBeenCalledTimes(1);
    expectFocused("hit-1");
    expect(h.writeText).not.toHaveBeenCalled();
  });

  it("copies the whisper without focusing when the click action is copy", () => {
    h.context.overlaySettings.marketAlertClickAction = "copy";
    const hit = hitWith();

    clickHandlerFor(hit)?.();

    expect(h.writeText).toHaveBeenCalledWith(hit.whisper);
    expect(h.window.show).not.toHaveBeenCalled();
    expect(h.window.focus).not.toHaveBeenCalled();
    expect(h.window.webContents.send).not.toHaveBeenCalled();
  });

  it("falls back to opening the hit when copy has no whisper to copy", () => {
    h.context.overlaySettings.marketAlertClickAction = "copy";

    clickHandlerFor(hitWith({ whisper: undefined }))?.();

    expect(h.writeText).not.toHaveBeenCalled();
    expectFocused("hit-1");
  });

  it("falls back to opening the hit when the clipboard write throws", () => {
    h.context.overlaySettings.marketAlertClickAction = "copy";
    h.writeText.mockImplementation(() => {
      throw new Error("clipboard busy");
    });

    clickHandlerFor(hitWith())?.();

    expect(h.writeText).toHaveBeenCalledTimes(1);
    expect(h.warn).toHaveBeenCalledTimes(1);
    expectFocused("hit-1");
  });

  it("gives a delivery without a hit no click handler", () => {
    expect(clickHandlerFor(undefined)).toBeUndefined();
  });

  it("does nothing when the main window is gone", () => {
    h.context.mainWindow = null;

    clickHandlerFor(hitWith())?.();

    expect(h.window.webContents.send).not.toHaveBeenCalled();
  });
});
