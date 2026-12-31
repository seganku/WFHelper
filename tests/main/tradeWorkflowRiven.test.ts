import { beforeEach, describe, expect, it, vi } from "vitest";

import { OVERLAY_SETTINGS_DEFAULTS } from "../../config/runtime/overlaySettings";
import type { TradeEvent } from "../../config/shared/statsTypes";
import type { ParsedLogTrade } from "../../services/eeLogMonitor";

// The real matcher runs behind the real workflow: only the network edges are faked.
const h = vi.hoisted(() => ({
  showTradeNotification: vi.fn(),
  recordTradeFromLog: vi.fn(),
  markTradeWfmClosed: vi.fn(),
  getMyContracts: vi.fn(),
  closeContract: vi.fn(),
  getMyOrders: vi.fn(),
  closeOrder: vi.fn(),
}));

vi.mock("electron", () => ({ app: { getPath: () => "D:/user-data" } }));
vi.mock("../../ipc/tradeNotificationIpc", () => ({
  showTradeNotification: h.showTradeNotification,
}));
vi.mock("../../ipc/worldStateIpc", () => ({ sendDesktopNotificationRaw: vi.fn() }));
vi.mock("../../services/tradeTracker", () => ({
  recordTradeFromLog: h.recordTradeFromLog,
  markTradeWfmClosed: h.markTradeWfmClosed,
}));
vi.mock("../../services/wfmSession", () => ({ getToken: () => "token" }));
vi.mock("../../services/wfmOrders", () => ({
  getMyOrders: h.getMyOrders,
  closeOrder: h.closeOrder,
}));
vi.mock("../../services/wfmCatalog", () => ({
  isLoaded: () => true,
  lookupByName: () => null,
  lookupItemDetails: async () => null,
  resolveSetMembership: async () => ({ kind: "not-set" }),
}));
vi.mock("../../services/wfmContracts", () => ({
  getMyContracts: h.getMyContracts,
  closeContract: h.closeContract,
  auctionChangeCount: () => 0,
}));
vi.mock("../../services/logger", () => ({
  withScope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const RIVEN = "Rubico Visio-Critatis";

function trade(rank: number): ParsedLogTrade {
  return {
    partner: "Buyer",
    platChange: 50,
    type: "sale",
    logStamp: "1.000",
    items: [{ displayName: `${RIVEN} (RIVEN RANK ${rank})`, count: 1, direction: "given" }],
  };
}

const EVENT: TradeEvent = {
  id: "trade-1",
  date: "2026-08-30T10:00:00.000Z",
  type: "sale",
  partner: "Buyer",
  platChange: 50,
  items: [
    {
      internalName: "/Lotus/Upgrades/Mods/Randomized/RifleRandomModRare",
      displayName: `${RIVEN} (RIVEN RANK 8)`,
      count: 1,
      direction: "given",
    },
  ],
};

function auction(id: string, platinum: number, modRank: number) {
  return {
    id,
    weaponUrlName: "rubico",
    rivenSuffix: "visio-critatis",
    itemThumb: null,
    platinum,
    modRank,
  };
}

function listed(...contracts: ReturnType<typeof auction>[]) {
  h.getMyContracts.mockResolvedValue({ contracts, page: 1, totalPages: null, hasMore: false });
}

async function runTrade(rank: number): Promise<void> {
  await runSale(trade(rank));
}

async function runSale(sale: ParsedLogTrade): Promise<void> {
  vi.resetModules();
  const ctx = (await import("../../ipc/context")).default;
  ctx.mainWindow = null;
  ctx.overlaySettings = {
    ...OVERLAY_SETTINGS_DEFAULTS,
    tradeNotificationOverlayEnabled: true,
    autoCloseWfmOrders: true,
  } as unknown as typeof ctx.overlaySettings;
  const workflow = await import("../../ipc/tradeWorkflow");
  workflow.handleConfirmedTrade(sale);
  await vi.waitFor(() => expect(h.showTradeNotification).toHaveBeenCalled());
}

describe("trade workflow with riven auctions", () => {
  beforeEach(() => {
    for (const mock of Object.values(h)) mock.mockReset();
    h.recordTradeFromLog.mockReturnValue(EVENT);
    h.closeContract.mockResolvedValue(undefined);
    h.getMyOrders.mockResolvedValue({ sell: [], buy: [] });
    h.closeOrder.mockResolvedValue(undefined);
  });

  it("closes neither twin listed at ranks 8 and 0, even for the rank sold", async () => {
    listed(auction("auction-rank-0", 400, 0), auction("auction-rank-8", 100, 8));

    await runTrade(8);

    expect(h.closeContract).not.toHaveBeenCalled();
    expect(h.markTradeWfmClosed).not.toHaveBeenCalled();
    expect(h.showTradeNotification.mock.calls[0][1]).toBe("no-match");
  });

  it("closes a lone auction of that roll even when its listed rank is stale", async () => {
    listed(auction("auction-rank-0", 100, 0));

    await runTrade(8);

    expect(h.closeContract).toHaveBeenCalledWith("auction-rank-0");
    expect(h.showTradeNotification.mock.calls[0][1]).toBe("closed");
  });

  it("closes neither twin when both differ from the traded rank", async () => {
    listed(auction("auction-a", 100, 0), auction("auction-b", 100, 3));

    await runTrade(8);

    expect(h.closeContract).not.toHaveBeenCalled();
    expect(h.showTradeNotification.mock.calls[0][1]).toBe("no-match");
  });

  it.each([
    { label: "different prices", prices: [100, 400] },
    { label: "the same price", prices: [100, 100] },
  ])("closes neither twin and reports no listing matched, $label", async ({ prices }) => {
    listed(auction("auction-a", prices[0], 8), auction("auction-b", prices[1], 8));

    await runTrade(8);

    expect(h.closeContract).not.toHaveBeenCalled();
    expect(h.markTradeWfmClosed).not.toHaveBeenCalled();
    // Never "closed": the seller must go and end the listing by hand.
    expect(h.showTradeNotification.mock.calls[0][1]).toBe("no-match");
  });

  it("closes nothing and reports no listing matched when a later page fails", async () => {
    h.getMyContracts
      .mockResolvedValueOnce({
        contracts: [auction("auction-a", 100, 8)],
        page: 1,
        totalPages: null,
        hasMore: true,
      })
      .mockRejectedValueOnce(new Error("offline"));

    await runTrade(8);

    expect(h.closeContract).not.toHaveBeenCalled();
    expect(h.showTradeNotification.mock.calls[0][1]).toBe("no-match");
  });
  describe("a sale of an ordinary item and a riven with twins", () => {
    const CHASSIS = "Ash Prime Chassis";
    const mixedSale: ParsedLogTrade = {
      partner: "Buyer",
      platChange: 80,
      type: "sale",
      logStamp: "1.000",
      items: [
        { displayName: CHASSIS, count: 1, direction: "given" },
        { displayName: `${RIVEN} (RIVEN RANK 8)`, count: 1, direction: "given" },
      ],
    };
    const sellOrder = {
      id: "order-chassis",
      orderType: "sell",
      platinum: 30,
      quantity: 1,
      visible: true,
      modRank: null,
      subtype: null,
      itemId: null,
      itemName: CHASSIS,
      itemUrlName: "ash_prime_chassis",
      itemThumb: null,
    };

    it.each([
      { label: "the same price", prices: [100, 100] },
      { label: "different prices", prices: [100, 400] },
    ])("closes the listing and lists the riven as left open, $label", async ({ prices }) => {
      h.getMyOrders.mockResolvedValue({ sell: [sellOrder], buy: [] });
      listed(auction("auction-a", prices[0], 8), auction("auction-b", prices[1], 8));

      await runSale(mixedSale);

      expect(h.closeOrder).toHaveBeenCalledWith("order-chassis", 1);
      expect(h.closeContract).not.toHaveBeenCalled();
      const [payload, status] = h.showTradeNotification.mock.calls[0];
      expect(status).toBe("closed");
      expect(payload.itemName).toBe(CHASSIS);
      expect(payload.leftOpen).toEqual([RIVEN]);
    });

    it("lists no left-open riven when its only auction is closed", async () => {
      h.getMyOrders.mockResolvedValue({ sell: [sellOrder], buy: [] });
      listed(auction("auction-a", 100, 8));

      await runSale(mixedSale);

      expect(h.closeContract).toHaveBeenCalledWith("auction-a");
      expect(h.showTradeNotification.mock.calls[0][0].leftOpen).toBeUndefined();
    });

    it("lists the riven as left open when only twins were sold", async () => {
      listed(auction("auction-a", 100, 8), auction("auction-b", 100, 8));

      await runTrade(8);

      const [payload, status] = h.showTradeNotification.mock.calls[0];
      expect(status).toBe("no-match");
      expect(payload.leftOpen).toEqual([RIVEN]);
    });
  });
});
