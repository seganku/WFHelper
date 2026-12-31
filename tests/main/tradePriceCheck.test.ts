import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  logPath: "",
  show: vi.fn(),
  orders: [] as unknown[],
  contracts: [] as unknown[],
  // One entry per page; unset means everything on page one. A function throws that page.
  pages: null as Array<{ contracts: unknown[]; hasMore: boolean } | Error> | null,
  dbwin: null as ((line: string) => void) | null,
  dbwinActive: false,
}));

vi.mock("chokidar", () => ({
  default: { watch: () => ({ on: () => undefined, close: () => undefined }) },
}));
vi.mock("../../services/eeLogPath", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/eeLogPath")>()),
  resolveEeLogPath: () => hoisted.logPath,
}));
vi.mock("../../services/dbwinMonitor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/dbwinMonitor")>()),
  isDbwinActive: () => hoisted.dbwinActive,
  startDbwinWorker: (onLine: (line: string) => void) => {
    hoisted.dbwin = onLine;
  },
  stopDbwinWorker: () => undefined,
}));
vi.mock("../../ipc/tradeNotificationIpc", () => ({ showTradeNotification: hoisted.show }));
vi.mock("../../ipc/worldStateIpc", () => ({ sendDesktopNotificationRaw: vi.fn() }));
vi.mock("../../services/wfmSession", () => ({ getToken: () => "token" }));
vi.mock("../../services/wfmOrders", () => ({
  getMyOrders: async () => ({ sell: hoisted.orders, buy: [] }),
}));
vi.mock("../../services/wfmContracts", () => ({
  auctionChangeCount: () => 0,
  getMyContracts: async ({ page = 1 }: { page?: number } = {}) => {
    const entry = hoisted.pages?.[page - 1];
    if (entry instanceof Error) throw entry;
    return { page, ...(entry ?? { contracts: hoisted.contracts, hasMore: false }) };
  },
}));
vi.mock("../../services/wfmCatalog", () => ({
  isLoaded: () => true,
  lookupByName: () => null,
  lookupItemDetails: async () => null,
  resolveSetMembership: async () => null,
}));

import ctx from "../../ipc/context";
import { forceEeLogPoll, startWatching, stopWatching } from "../../services/eeLogMonitor";
import { onTradeDialogOpen } from "../../services/tradeDialogWatch";
import { registerTradePriceCheck } from "../../services/tradePriceCheck";

const TAIL = ", title= leftItem=/Menu/Confirm_Item_Ok, rightItem=/Menu/Confirm_Item_Cancel)";

function saleDialog(stamp: string, item: string, partner: string, platinum: number): string[] {
  return [
    `${stamp} Script [Info]: Dialog.lua: Dialog::CreateOkCancel(description=` +
      "Are you sure you want to accept this trade? You are offering:",
    `\r${item}`,
    "",
    `and will receive from ${partner} the following:`,
    `\rPlatinum x ${platinum}${TAIL}`,
  ];
}

function order(
  itemName: string,
  itemUrlName: string,
  modRank: number | null,
  bundle: { platinum: number; quantity: number; perTrade: number } = {
    platinum: 150,
    quantity: 1,
    perTrade: 1,
  },
) {
  return {
    id: `o-${itemUrlName}`,
    itemId: `id-${itemUrlName}`,
    itemName,
    itemUrlName,
    itemThumb: null,
    ...bundle,
    modRank,
    type: "sell",
    visible: true,
  };
}

const ORIGINAL_PLATFORM = process.platform;

function auction(
  platinum: number,
  id = "auction-1",
  rivenSuffix = "visio-critatis",
  modRank: number | null = null,
) {
  return { id, weaponUrlName: "rubico", rivenSuffix, itemThumb: null, platinum, modRank };
}

describe("price warning from the log", () => {
  let tmpDir = "";
  beforeEach(() => {
    // The live DBWIN feed is only started on Windows.
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    hoisted.dbwin = null;
    hoisted.contracts = [];
    hoisted.pages = null;
    hoisted.orders = [];
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wfhelper-price-"));
    hoisted.logPath = path.join(tmpDir, "EE.log");
    fs.writeFileSync(hoisted.logPath, "");
    hoisted.show.mockReset();
    ctx.overlaySettings = { ...ctx.overlaySettings, tradeNotificationOverlayEnabled: true };
    registerTradePriceCheck();
    startWatching({});
  });
  afterEach(() => {
    onTradeDialogOpen(null);
    stopWatching();
    Object.defineProperty(process, "platform", { value: ORIGINAL_PLATFORM, configurable: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const append = (lines: string[]) => {
    fs.appendFileSync(hoisted.logPath, lines.join("\n") + "\n");
    forceEeLogPoll();
  };

  it("warns for a ranked mod sold far below its listing", async () => {
    hoisted.orders = [order("Ammo Drum", "ammo_drum", 0)];
    append(saleDialog("785.651", "Ammo Drum (UNCOMMON RANK 0)", "Buyer", 1));
    await vi.waitFor(() => expect(hoisted.show).toHaveBeenCalled(), { timeout: 2000 });
  });

  describe("a listing that sells a bundle per price", () => {
    const bundled = () =>
      order("Vitus Essence", "vitus_essence", null, { platinum: 30, quantity: 6, perTrade: 3 });

    it("stays quiet when the bundle's price is paid in full", async () => {
      hoisted.orders = [bundled()];
      append(saleDialog("685.651", "Vitus Essence x 3", "Buyer", 30));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(hoisted.show).not.toHaveBeenCalled();
    });

    it("warns when a platinum is missing, listing the bundle's price", async () => {
      hoisted.orders = [bundled()];
      append(saleDialog("686.651", "Vitus Essence x 3", "Buyer", 29));
      await vi.waitFor(() => expect(hoisted.show).toHaveBeenCalled(), { timeout: 2000 });
      expect(hoisted.show.mock.calls[0][1]).toBe("price-low");
      expect(hoisted.show.mock.calls[0][0]).toMatchObject({ platinum: 29, listedPlatinum: 30 });
    });
  });

  it("warns for a veiled riven sold far below its listing", async () => {
    hoisted.orders = [order("Rifle Riven Mod (Veiled)", "rifle_riven_mod_(veiled)", null)];
    append(saleDialog("885.651", "Rifle Riven Mod (RIVEN RANK 0)", "Buyer", 1));
    await vi.waitFor(() => expect(hoisted.show).toHaveBeenCalled(), { timeout: 2000 });
  });

  const rivenDialog = (stamp: string, platinum: number, rank = 0) =>
    append(saleDialog(stamp, `Rubico Visio-Critatis (RIVEN RANK ${rank})`, "Buyer", platinum));

  it.each([
    { label: "alone", stamp: "1085.651", orders: [] as unknown[] },
    {
      label: "beside an unrelated sell order",
      stamp: "1086.651",
      orders: [order("Ammo Drum", "ammo_drum", 0)],
    },
  ])("warns for an unveiled riven sold below its auction, $label", async ({ orders, stamp }) => {
    hoisted.contracts = [auction(100)];
    hoisted.orders = orders;
    rivenDialog(stamp, 1);
    await vi.waitFor(() => expect(hoisted.show).toHaveBeenCalled(), { timeout: 2000 });
    expect(hoisted.show.mock.calls[0][1]).toBe("price-low");
    expect(hoisted.show.mock.calls[0][0]).toMatchObject({ platinum: 1, listedPlatinum: 100 });
  });

  it.each([
    { platinum: 100, stamp: "1185.651" },
    { platinum: 150, stamp: "1186.651" },
  ])("stays quiet when $platinum meets the auction price", async ({ platinum, stamp }) => {
    hoisted.contracts = [auction(100)];
    rivenDialog(stamp, platinum);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(hoisted.show).not.toHaveBeenCalled();
  });

  it.each([
    { label: "cheaper first", asks: [100, 400], stamp: "1285.651" },
    { label: "dearer first", asks: [400, 100], stamp: "1286.651" },
  ])("stays quiet for same-named auctions at different prices, $label", async ({ asks, stamp }) => {
    hoisted.contracts = [auction(asks[0], "auction-a"), auction(asks[1], "auction-b")];
    rivenDialog(stamp, 1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(hoisted.show).not.toHaveBeenCalled();
  });

  it("warns for same-named auctions that ask the same price", async () => {
    hoisted.contracts = [auction(100, "auction-a"), auction(100, "auction-b")];
    rivenDialog("1385.651", 1);
    await vi.waitFor(() => expect(hoisted.show).toHaveBeenCalled(), { timeout: 2000 });
    expect(hoisted.show.mock.calls[0][0]).toMatchObject({ listedPlatinum: 100 });
  });

  it("warns on the shared price of twins listed at other ranks than the dialog's", async () => {
    hoisted.contracts = [
      auction(100, "auction-rank-0", "visio-critatis", 0),
      auction(100, "auction-rank-8", "visio-critatis", 8),
    ];
    rivenDialog("1585.651", 1, 0);
    await vi.waitFor(() => expect(hoisted.show).toHaveBeenCalled(), { timeout: 2000 });
    expect(hoisted.show.mock.calls[0][0]).toMatchObject({ listedPlatinum: 100 });
  });

  it("stays quiet for twins at ranks 8 and 0 when a rank-0 riven is offered", async () => {
    hoisted.contracts = [
      auction(400, "auction-rank-8", "visio-critatis", 8),
      auction(100, "auction-rank-0", "visio-critatis", 0),
    ];
    rivenDialog("1585.661", 1, 0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(hoisted.show).not.toHaveBeenCalled();
  });

  it("stays quiet for twins of one rank at different prices", async () => {
    hoisted.contracts = [
      auction(100, "auction-a", "visio-critatis", 8),
      auction(400, "auction-b", "visio-critatis", 8),
    ];
    rivenDialog("1585.751", 1, 8);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(hoisted.show).not.toHaveBeenCalled();
  });

  it("warns for the only auction of that roll whatever its rank", async () => {
    hoisted.contracts = [auction(500, "auction-rank-0", "visio-critatis", 0)];
    rivenDialog("1585.851", 1, 8);
    await vi.waitFor(() => expect(hoisted.show).toHaveBeenCalled(), { timeout: 2000 });
    expect(hoisted.show.mock.calls[0][0]).toMatchObject({ listedPlatinum: 500 });
  });

  it("stays quiet for twins that all differ from the dialog rank at different prices", async () => {
    hoisted.contracts = [
      auction(100, "auction-a", "visio-critatis", 0),
      auction(400, "auction-b", "visio-critatis", 3),
    ];
    rivenDialog("1585.861", 1, 8);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(hoisted.show).not.toHaveBeenCalled();
  });

  it("stays quiet when the twin with another price is on the second page", async () => {
    hoisted.pages = [
      { contracts: [auction(100, "auction-a")], hasMore: true },
      { contracts: [auction(400, "auction-b")], hasMore: false },
    ];
    rivenDialog("1585.951", 1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(hoisted.show).not.toHaveBeenCalled();
  });

  it("warns for an auction that only the second page holds", async () => {
    hoisted.pages = [
      { contracts: [auction(500, "auction-other", "croni-tempis")], hasMore: true },
      { contracts: [auction(100, "auction-late")], hasMore: false },
    ];
    rivenDialog("1586.051", 1);
    await vi.waitFor(() => expect(hoisted.show).toHaveBeenCalled(), { timeout: 2000 });
    expect(hoisted.show.mock.calls[0][0]).toMatchObject({ listedPlatinum: 100 });
  });

  it("stays quiet when a later page cannot be read", async () => {
    hoisted.pages = [
      { contracts: [auction(100, "auction-a")], hasMore: true },
      new Error("offline"),
    ];
    rivenDialog("1586.151", 1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(hoisted.show).not.toHaveBeenCalled();
  });

  it("matches an auction whose suffix carries an accent the dialog lacks", async () => {
    hoisted.contracts = [auction(100, "auction-accent", "Visio-Crítatis")];
    rivenDialog("1385.751", 1);
    await vi.waitFor(() => expect(hoisted.show).toHaveBeenCalled(), { timeout: 2000 });
    expect(hoisted.show.mock.calls[0][0]).toMatchObject({ listedPlatinum: 100 });
  });

  it("stays quiet when the only auction has another accented roll", async () => {
    hoisted.contracts = [auction(500, "auction-other", "Croní-Tempis")];
    rivenDialog("1385.851", 1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(hoisted.show).not.toHaveBeenCalled();
  });

  it("stays quiet when the only auction of the weapon has another roll", async () => {
    hoisted.contracts = [auction(500, "auction-other", "croni-tempis")];
    rivenDialog("1485.651", 1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(hoisted.show).not.toHaveBeenCalled();
  });

  // DBWIN hands over the whole dialog entry as one message, line breaks inside.
  it("warns from the live dialog message", async () => {
    hoisted.dbwinActive = true;
    try {
      hoisted.orders = [order("Ammo Drum", "ammo_drum", 0)];
      expect(hoisted.dbwin).not.toBeNull();
      hoisted.dbwin?.(saleDialog("985.651", "Ammo Drum (UNCOMMON RANK 0)", "Buyer", 1).join("\n"));
      await vi.waitFor(() => expect(hoisted.show).toHaveBeenCalled(), { timeout: 2000 });
    } finally {
      hoisted.dbwinActive = false;
    }
  });
});
