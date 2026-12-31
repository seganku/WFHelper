import { beforeEach, describe, expect, it, vi } from "vitest";

import { OVERLAY_SETTINGS_DEFAULTS } from "../../config/runtime/overlaySettings";
import type { TradeEvent } from "../../config/shared/statsTypes";
import type { ParsedLogTrade } from "../../services/eeLogMonitor";

const h = vi.hoisted(() => ({
  showTradeNotification: vi.fn(),
  sendDesktopNotification: vi.fn(),
  recordTradeFromLog: vi.fn(),
  markTradeWfmClosed: vi.fn(),
  matchTradeToOrdersWithCoverage: vi.fn(),
  closeMatchedOrder: vi.fn(),
  getToken: vi.fn(),
}));

vi.mock("electron", () => ({ app: { getPath: () => "D:/user-data" } }));

vi.mock("../../ipc/tradeNotificationIpc", () => ({
  showTradeNotification: h.showTradeNotification,
}));

vi.mock("../../ipc/worldStateIpc", () => ({
  sendDesktopNotificationRaw: h.sendDesktopNotification,
}));

vi.mock("../../services/tradeTracker", () => ({
  recordTradeFromLog: h.recordTradeFromLog,
  markTradeWfmClosed: h.markTradeWfmClosed,
}));

vi.mock("../../services/tradeWfmMatcher", () => ({
  matchTradeToOrdersWithCoverage: h.matchTradeToOrdersWithCoverage,
  closeMatchedOrder: h.closeMatchedOrder,
}));

vi.mock("../../services/wfmSession", () => ({ getToken: h.getToken }));

vi.mock("../../services/logger", () => ({
  withScope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const EVENT: TradeEvent = {
  id: "trade-1",
  date: "2026-08-30T10:00:00.000Z",
  type: "sale",
  partner: "Buyer",
  platChange: 45,
  items: [
    {
      internalName: "/Lotus/Types/Recipes/AshPrimeChassis",
      displayName: "Ash Prime Chassis",
      count: 1,
      direction: "given",
      wfmSlug: "ash_prime_chassis",
    },
  ],
};

const MATCH = {
  kind: "order",
  orderId: "order-1",
  itemName: "Ash Prime Chassis",
  itemUrlName: "ash_prime_chassis",
  itemThumb: null,
  quantity: 1,
  platinum: 45,
  partner: "Buyer",
  type: "sale",
};

async function setup(overrides: Record<string, unknown> = {}) {
  vi.resetModules();
  for (const mock of Object.values(h)) mock.mockReset();
  h.recordTradeFromLog.mockReturnValue(EVENT);
  h.getToken.mockReturnValue(null);

  const ctx = (await import("../../ipc/context")).default;
  ctx.mainWindow = null;
  ctx.overlaySettings = {
    ...OVERLAY_SETTINGS_DEFAULTS,
    ...overrides,
  } as unknown as typeof ctx.overlaySettings;
  const workflow = await import("../../ipc/tradeWorkflow");
  return { workflow };
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("trade workflow notification routing", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the toast while the overlay is enabled", async () => {
    const { workflow } = await setup({
      tradeNotificationOverlayEnabled: true,
      tradeDesktopNotificationsEnabled: true,
    });

    workflow.handleConfirmedTrade({} as ParsedLogTrade);
    await flushPromises();

    expect(h.showTradeNotification).toHaveBeenCalledTimes(1);
    expect(h.showTradeNotification.mock.calls[0][1]).toBe("detected");
    // The toast controller owns the desktop notification on this path.
    expect(h.sendDesktopNotification).not.toHaveBeenCalled();
  });

  it("still raises the desktop notification when only the overlay is off", async () => {
    const { workflow } = await setup({
      tradeNotificationOverlayEnabled: false,
      tradeDesktopNotificationsEnabled: true,
    });

    workflow.handleConfirmedTrade({} as ParsedLogTrade);
    await flushPromises();

    expect(h.showTradeNotification).not.toHaveBeenCalled();
    expect(h.sendDesktopNotification).toHaveBeenCalledWith(
      "Trade Finished",
      "Ash Prime Chassis 45p with Buyer",
      "trade",
    );
  });

  it("stays silent when both the overlay and the desktop toggle are off", async () => {
    const { workflow } = await setup({
      tradeNotificationOverlayEnabled: false,
      tradeDesktopNotificationsEnabled: false,
    });

    workflow.handleConfirmedTrade({} as ParsedLogTrade);
    await flushPromises();

    expect(h.showTradeNotification).not.toHaveBeenCalled();
    expect(h.sendDesktopNotification).not.toHaveBeenCalled();
  });

  it("carries the closed-listing title through the suppressed-overlay path", async () => {
    const { workflow } = await setup({
      tradeNotificationOverlayEnabled: false,
      tradeDesktopNotificationsEnabled: true,
      autoCloseWfmOrders: true,
    });
    h.getToken.mockReturnValue("token");
    const match = {
      kind: "order",
      orderId: "order-1",
      itemName: "Ash Prime Chassis",
      itemUrlName: "ash_prime_chassis",
      itemThumb: null,
      quantity: 2,
      platinum: 45,
      partner: "Buyer",
      type: "sale",
    };
    h.matchTradeToOrdersWithCoverage.mockResolvedValue({ matches: [match], leftOpen: [] });
    h.closeMatchedOrder.mockResolvedValue(true);

    workflow.handleConfirmedTrade({} as ParsedLogTrade);
    await flushPromises();
    await flushPromises();

    expect(h.sendDesktopNotification).toHaveBeenCalledWith(
      "Listing Closed",
      "2x Ash Prime Chassis 45p with Buyer",
      "trade",
    );
  });

  it("carries the riven left open into the desktop notification", async () => {
    const { workflow } = await setup({
      tradeNotificationOverlayEnabled: false,
      tradeDesktopNotificationsEnabled: true,
      autoCloseWfmOrders: true,
    });
    h.getToken.mockReturnValue("token");
    h.matchTradeToOrdersWithCoverage.mockResolvedValue({
      matches: [],
      leftOpen: ["Rubico Visio-Critatis"],
    });

    workflow.handleConfirmedTrade({} as ParsedLogTrade);
    await flushPromises();
    await flushPromises();

    expect(h.sendDesktopNotification).toHaveBeenCalledWith(
      "No Listing Matched",
      "Ash Prime Chassis 45p with Buyer · Close manually: Rubico Visio-Critatis",
      "trade",
    );
  });

  it("reports all traded items when only one listing closed", async () => {
    const { workflow } = await setup({
      tradeNotificationOverlayEnabled: true,
      autoCloseWfmOrders: true,
    });
    h.getToken.mockReturnValue("token");
    h.recordTradeFromLog.mockReturnValue({
      ...EVENT,
      items: [
        EVENT.items[0],
        { displayName: "Ash Prime Systems", count: 2, direction: "given", internalName: "" },
      ],
    });
    h.matchTradeToOrdersWithCoverage.mockResolvedValue({
      matches: [
        {
          kind: "order",
          orderId: "order-1",
          itemName: "Ash Prime Chassis",
          itemUrlName: null,
          itemThumb: null,
          quantity: 1,
          platinum: 45,
          partner: "Buyer",
          type: "sale",
        },
      ],
      leftOpen: [],
    });
    h.closeMatchedOrder.mockResolvedValue(true);

    workflow.handleConfirmedTrade({} as ParsedLogTrade);
    await flushPromises();
    await flushPromises();

    expect(h.showTradeNotification).toHaveBeenCalledWith(
      expect.objectContaining({ itemName: "Ash Prime Chassis, 2x Ash Prime Systems", quantity: 1 }),
      "closed",
    );
  });

  it("separates a thrown order lookup from a checked no-match", async () => {
    const { workflow } = await setup({
      tradeNotificationOverlayEnabled: true,
      tradeDesktopNotificationsEnabled: true,
      autoCloseWfmOrders: true,
    });
    h.getToken.mockReturnValue("token");
    h.matchTradeToOrdersWithCoverage.mockRejectedValue(new Error("warframe.market unreachable"));

    workflow.handleConfirmedTrade({} as ParsedLogTrade);
    await flushPromises();
    await flushPromises();

    expect(h.showTradeNotification.mock.calls[0][1]).toBe("match-failed");
  });

  it.each([true, false])(
    "suppresses unmatched trades on both channels when WFM-only is enabled (auto-close %s)",
    async (autoClose) => {
      const { workflow } = await setup({
        tradeNotificationOverlayEnabled: true,
        tradeDesktopNotificationsEnabled: true,
        tradeNotificationsWfmOnly: true,
        autoCloseWfmOrders: autoClose,
      });
      h.getToken.mockReturnValue("token");
      h.matchTradeToOrdersWithCoverage.mockResolvedValue({
        matches: [],
        priceOnly: [],
        leftOpen: [],
        complete: false,
      });

      workflow.handleConfirmedTrade({} as ParsedLogTrade);
      await flushPromises();
      await flushPromises();

      expect(h.recordTradeFromLog).toHaveBeenCalledOnce();
      expect(h.matchTradeToOrdersWithCoverage).toHaveBeenCalledOnce();
      expect(h.showTradeNotification).not.toHaveBeenCalled();
      expect(h.sendDesktopNotification).not.toHaveBeenCalled();
      expect(h.closeMatchedOrder).not.toHaveBeenCalled();
    },
  );

  it("does not notify while signed out or when the lookup fails in WFM-only mode", async () => {
    const { workflow } = await setup({
      tradeNotificationsWfmOnly: true,
      tradeNotificationOverlayEnabled: true,
      tradeDesktopNotificationsEnabled: true,
    });
    workflow.handleConfirmedTrade({} as ParsedLogTrade);
    await flushPromises();
    expect(h.matchTradeToOrdersWithCoverage).not.toHaveBeenCalled();

    h.getToken.mockReturnValue("token");
    h.matchTradeToOrdersWithCoverage.mockRejectedValue(new Error("lookup failed"));
    workflow.handleConfirmedTrade({} as ParsedLogTrade);
    await flushPromises();
    await flushPromises();
    expect(h.showTradeNotification).not.toHaveBeenCalled();
    expect(h.sendDesktopNotification).not.toHaveBeenCalled();
    expect(h.recordTradeFromLog).toHaveBeenCalledTimes(2);
  });

  it("notifies for a matched listing without closing it when auto-close is disabled", async () => {
    const { workflow } = await setup({
      tradeNotificationsWfmOnly: true,
      tradeNotificationOverlayEnabled: false,
      tradeDesktopNotificationsEnabled: true,
      autoCloseWfmOrders: false,
    });
    h.getToken.mockReturnValue("token");
    h.matchTradeToOrdersWithCoverage.mockResolvedValue({
      matches: [MATCH],
      priceOnly: [],
      leftOpen: [],
      complete: true,
    });

    workflow.handleConfirmedTrade({} as ParsedLogTrade);
    await flushPromises();
    await flushPromises();

    expect(h.sendDesktopNotification).toHaveBeenCalledWith(
      "Trade Finished",
      "Ash Prime Chassis 45p with Buyer",
      "trade",
    );
    expect(h.closeMatchedOrder).not.toHaveBeenCalled();
    expect(h.markTradeWfmClosed).not.toHaveBeenCalled();
  });

  it.each([
    [true, "closed"],
    [false, "close-failed"],
  ] as const)("notifies for a matched listing when closing returns %s", async (closed, status) => {
    const { workflow } = await setup({
      tradeNotificationsWfmOnly: true,
      tradeNotificationOverlayEnabled: true,
      autoCloseWfmOrders: true,
    });
    h.getToken.mockReturnValue("token");
    h.matchTradeToOrdersWithCoverage.mockResolvedValue({
      matches: [MATCH],
      priceOnly: [],
      leftOpen: [],
      complete: true,
    });
    h.closeMatchedOrder.mockResolvedValue(closed);

    workflow.handleConfirmedTrade({} as ParsedLogTrade);
    await flushPromises();
    await flushPromises();
    expect(h.closeMatchedOrder).toHaveBeenCalledOnce();
    expect(h.showTradeNotification).toHaveBeenCalledWith(expect.objectContaining(MATCH), status);
    expect(h.markTradeWfmClosed).toHaveBeenCalledTimes(closed ? 1 : 0);
  });

  it("notifies for verified price-only riven listings without closing them", async () => {
    const { workflow } = await setup({
      tradeNotificationsWfmOnly: true,
      tradeNotificationOverlayEnabled: true,
      autoCloseWfmOrders: true,
    });
    h.getToken.mockReturnValue("token");
    h.matchTradeToOrdersWithCoverage.mockResolvedValue({
      matches: [],
      priceOnly: [{ ...MATCH, kind: "contract" }],
      leftOpen: ["Ash Prime Chassis"],
      complete: true,
    });

    workflow.handleConfirmedTrade({} as ParsedLogTrade);
    await flushPromises();
    await flushPromises();
    expect(h.showTradeNotification).toHaveBeenCalledWith(
      expect.objectContaining({ leftOpen: ["Ash Prime Chassis"] }),
      "detected",
    );
    expect(h.closeMatchedOrder).not.toHaveBeenCalled();
  });
});
