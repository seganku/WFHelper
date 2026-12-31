import { withScope } from "./logger";
import * as wfmOrders from "./wfmOrders";
import type { NormalisedOrder } from "./wfmOrders";
import * as wfmSession from "./wfmSession";
import * as wfmCatalog from "./wfmCatalog";
import * as wfmContracts from "./wfmContracts";
import { lookupTradedCatalogItem } from "./tradeItemName";
import {
  isVeiledRivenName,
  parseTradedItemName,
  veiledRivenMarketName,
} from "../config/shared/tradeItemName";
import { normalizeForSearch, normalizeForSlug } from "../config/shared/textNormalize";
import { normalizeSubtype } from "../config/shared/wfmOrders";
import type { TradeType, TradeDirection } from "../config/shared/statsTypes";
import type { TradeMatchPayload } from "../config/shared/tradeMatch";

const log = withScope("tradeWfmMatcher");

interface ParsedTradeForMatching {
  partner: string;
  platChange: number;
  type: TradeType;
  items: Array<{ displayName: string; count: number; direction: TradeDirection }>;
}

type WfmTradeMatch = TradeMatchPayload;

const _recentlyClosedOrders = new Map<string, number>();
const CLOSE_DEDUP_MS = 30_000;
const CONTRACT_PAGE_LIMIT = 100;
// A hard stop so a paging bug on the WFM side cannot spin the fetch forever.
const CONTRACT_PAGE_CAP = 10;

function normalizeName(name: string): string {
  return normalizeForSearch(name.replace(/ Blueprint$/i, ""));
}

interface PreparedTradeItem {
  item: ParsedTradeForMatching["items"][number];
  parsed: ReturnType<typeof parseTradedItemName>;
  slug: string | null;
  remaining: number;
}

function perTradeOf(order: NormalisedOrder): number {
  return Math.max(1, order.perTrade ?? 1);
}

function closeableQuantity(order: NormalisedOrder, tradedQuantity: number): number {
  const available = Math.min(tradedQuantity, order.quantity || 1);
  return available % perTradeOf(order) === 0 ? available : 0;
}

// A localized client can store "Visi-crítacan"; the dialog spells it without the
// accent, and the slug fold would turn the accented letter into a separator.
function rivenSuffixKey(suffix: string): string | null {
  return normalizeForSlug(suffix.normalize("NFD").replace(/\p{M}/gu, ""));
}

async function matchesTradeRank(order: NormalisedOrder, rank: number): Promise<boolean> {
  if (order.modRank === rank) return true;
  if (rank !== 0 || order.modRank !== null || !order.itemId || !order.itemUrlName) return false;

  try {
    // Rankless mods still log RANK 0.
    const details = await wfmCatalog.lookupItemDetails(order.itemUrlName);
    return (
      details?.id === order.itemId &&
      details.url_name === order.itemUrlName &&
      details.hasRanks === false
    );
  } catch (err) {
    log.warn("[Matcher] Could not verify the item's rank policy:", String(err));
    return false;
  }
}

function cleanupRecentlyClosed(): void {
  const now = Date.now();
  for (const [id, ts] of _recentlyClosedOrders) {
    if (now - ts > CLOSE_DEDUP_MS) _recentlyClosedOrders.delete(id);
  }
}

interface MatchCoverage {
  /** Listings identified as the ones sold: safe to close. */
  matches: WfmTradeMatch[];
  /** Auctions that cannot be told apart but ask the same price: good for judging
   *  the offer, never for closing. */
  priceOnly: WfmTradeMatch[];
  /** Whether the matches and price-only auctions cover every traded item. */
  complete: boolean;
  /** Riven items whose auctions were left open for the seller to close by hand. */
  leftOpen: string[];
}

/** The matches, what was left open, and whether they cover every traded item
 *  (for the price check). */
export async function matchTradeToOrdersWithCoverage(
  trade: ParsedTradeForMatching,
): Promise<MatchCoverage> {
  const partial = (matches: WfmTradeMatch[]) => ({
    matches,
    priceOnly: [],
    complete: false,
    leftOpen: [],
  });
  if (!wfmSession.getToken()) {
    log.info("[Matcher] Skipping - not logged in to WFM");
    return partial([]);
  }

  const relevantItems = trade.items.filter((i) =>
    trade.type === "sale" ? i.direction === "given" : i.direction === "received",
  );

  if (relevantItems.length === 0) {
    log.info("[Matcher] No relevant items to match");
    return partial([]);
  }

  cleanupRecentlyClosed();

  if (relevantItems.length > 1 && !wfmCatalog.isLoaded()) {
    try {
      await wfmCatalog.ensureLoaded();
    } catch (err) {
      log.warn("[Matcher] Could not load the item catalog for set matching:", String(err));
    }
  }

  const matches: WfmTradeMatch[] = [];
  const usedOrderIds = new Set<string>();
  const preparedItems: PreparedTradeItem[] = relevantItems.map((item) => {
    const parsed = parseTradedItemName(item.displayName);
    const catalogItem = lookupTradedCatalogItem(item.displayName);
    return {
      item,
      parsed,
      slug: catalogItem?.url_name ?? null,
      remaining: item.count,
    };
  });

  const rivenResult = await matchRivenContracts(preparedItems, trade);
  matches.push(...rivenResult.matches);
  // An auction that cannot be told from another of a different price has no price to judge.
  const covered = () => ({
    matches,
    priceOnly: rivenResult.priceOnly,
    leftOpen: rivenResult.leftOpen,
    complete: !rivenResult.unpriced && preparedItems.every((item) => item.remaining < 1),
  });
  // Auctions may already cover every item; the sell orders are then not needed.
  if (preparedItems.every((item) => item.remaining < 1)) return covered();

  let orders: { sell: NormalisedOrder[]; buy: NormalisedOrder[] };
  try {
    orders = await wfmOrders.getMyOrders();
  } catch (err) {
    log.warn("[Matcher] Failed to fetch orders:", String(err));
    return covered();
  }

  const candidateOrders = trade.type === "sale" ? orders.sell : orders.buy;
  if (candidateOrders.length === 0) {
    log.info(`[Matcher] No ${trade.type === "sale" ? "sell" : "buy"} orders to match against`);
    return covered();
  }

  const tradedCounts = new Map<string, number>();
  for (const item of preparedItems) {
    if (!item.slug || item.remaining < 1) continue;
    tradedCounts.set(item.slug, (tradedCounts.get(item.slug) || 0) + item.remaining);
  }
  const setResult = await matchSetOrders(candidateOrders, tradedCounts, trade);
  matches.push(...setResult.matches);
  for (const match of setResult.matches) usedOrderIds.add(match.orderId);
  for (const [slug, consumed] of setResult.consumedCounts) {
    let remainingToConsume = consumed;
    for (const item of preparedItems) {
      if (item.slug !== slug || remainingToConsume < 1) continue;
      const used = Math.min(item.remaining, remainingToConsume);
      item.remaining -= used;
      remainingToConsume -= used;
    }
  }

  for (const prepared of preparedItems) {
    if (prepared.remaining < 1) continue;
    if (prepared.slug && setResult.blockedSlugs.has(prepared.slug)) continue;

    const normalizedItem = normalizeName(prepared.parsed.baseName);
    if (!normalizedItem) continue;
    // The dialog says "Rifle Riven Mod (RIVEN RANK 0)"; the market item is "Rifle Riven Mod (Veiled)".
    const veiled = isVeiledRivenName(prepared.parsed.baseName);
    const veiledName = veiled
      ? normalizeName(veiledRivenMarketName(prepared.parsed.baseName))
      : null;

    let matching = candidateOrders.filter((order: NormalisedOrder) => {
      if (_recentlyClosedOrders.has(order.id) || usedOrderIds.has(order.id)) return false;

      const orderItemName = normalizeName(String(order.itemName || ""));
      if (orderItemName === normalizedItem || orderItemName === veiledName) return true;
      if (prepared.slug && order.itemUrlName === prepared.slug) return true;

      return false;
    });

    // A veiled riven is always rank 0 and its listing carries no rank.
    if (prepared.parsed.rank != null && !veiled) {
      const rank = prepared.parsed.rank;
      const rankMatches = await Promise.all(matching.map((order) => matchesTradeRank(order, rank)));
      matching = matching.filter((_, index) => rankMatches[index]);
    }
    if (matching.length === 0) continue;
    // The trade log does not say whether the riven was revealed, so listings of
    // both kinds are indistinguishable: better no match than the wrong one.
    if (veiled && new Set(matching.map((order) => normalizeSubtype(order.subtype))).size > 1) {
      log.info(`[Matcher] "${prepared.parsed.baseName}" is listed both unrevealed and revealed`);
      continue;
    }

    matching.sort((a: NormalisedOrder, b: NormalisedOrder) => {
      if (relevantItems.length === 1) {
        const platDiffA = Math.abs((a.platinum || 0) - trade.platChange);
        const platDiffB = Math.abs((b.platinum || 0) - trade.platChange);
        if (platDiffA !== platDiffB) return platDiffA - platDiffB;
      }
      return (a.quantity || 1) - (b.quantity || 1);
    });

    const bestMatch = matching[0];
    const closeQty = closeableQuantity(bestMatch, prepared.remaining);
    if (closeQty < 1) {
      log.warn(`[Matcher] Order ${bestMatch.id} cannot close ${prepared.remaining} unit(s)`);
      continue;
    }

    usedOrderIds.add(bestMatch.id);
    prepared.remaining -= closeQty;
    matches.push({
      kind: "order",
      orderId: bestMatch.id,
      itemName: bestMatch.itemName || prepared.item.displayName,
      itemUrlName: bestMatch.itemUrlName || prepared.slug,
      itemThumb: bestMatch.itemThumb || null,
      quantity: closeQty,
      platinum: bestMatch.platinum || 0,
      perTrade: perTradeOf(bestMatch),
      partner: trade.partner,
      type: trade.type,
    });
  }

  if (matches.length === 0) {
    const tradedSummary = relevantItems
      .map((item) => `"${item.displayName}" x${item.count}`)
      .join(", ");
    log.info(
      `[Matcher] No matching WFM orders found for traded items: ${tradedSummary} ` +
        `(${candidateOrders.length} ${trade.type === "sale" ? "sell" : "buy"} order(s) checked)`,
    );
  }
  return covered();
}

type Contract = Awaited<ReturnType<typeof wfmContracts.getMyContracts>>["contracts"][number];

/** Every auction of the seller, following the pages. `complete` is false when a
 *  later page failed, the cap was hit, or the list moved while it was read, so a
 *  twin may be hiding or counted twice. */
async function fetchMyContracts(): Promise<{ contracts: Contract[]; complete: boolean } | null> {
  const byId = new Map<string, Contract>();
  const incomplete = () => ({ contracts: [...byId.values()], complete: false });
  // Closing, removing or creating an auction shifts every later one a page back.
  const changesBefore = wfmContracts.auctionChangeCount();
  const totals = new Set<number>();
  for (let page = 1; page <= CONTRACT_PAGE_CAP; page++) {
    let result: Awaited<ReturnType<typeof wfmContracts.getMyContracts>>;
    try {
      result = await wfmContracts.getMyContracts({ page, limit: CONTRACT_PAGE_LIMIT });
    } catch (err) {
      log.warn(`[Matcher] Failed to fetch riven auctions (page ${page}):`, String(err));
      return page === 1 ? null : incomplete();
    }
    // A page that is not the one asked for would repeat or skip auctions.
    if (page > 1 && result.page !== page) {
      log.warn(`[Matcher] Asked for riven auction page ${page}, got ${result.page}`);
      return incomplete();
    }
    if (typeof result.total === "number") totals.add(result.total);
    const known = byId.size;
    for (const contract of result.contracts) byId.set(contract.id, contract);
    if (!result.hasMore) {
      if (wfmContracts.auctionChangeCount() !== changesBefore) {
        log.warn("[Matcher] An auction was closed or created while the list was read");
        return incomplete();
      }
      // A total that disagrees with what was read means an auction was skipped
      // or seen twice, or the list changed through some other client.
      if (totals.size > 1 || (totals.size === 1 && !totals.has(byId.size))) {
        log.warn(
          `[Matcher] Riven auctions read ${byId.size}, the API reports ${[...totals].join("/")}`,
        );
        return incomplete();
      }
      return { contracts: [...byId.values()], complete: true };
    }
    if (byId.size === known) {
      log.warn(`[Matcher] Riven auction page ${page} added nothing but claims more pages`);
      return incomplete();
    }
  }
  log.warn(`[Matcher] Riven auctions exceed ${CONTRACT_PAGE_CAP} pages`);
  return incomplete();
}

/** The riven names of the items, once each. */
function openNames(items: PreparedTradeItem[]): string[] {
  return [...new Set(items.map((item) => item.parsed.baseName))];
}

async function matchRivenContracts(
  items: PreparedTradeItem[],
  trade: ParsedTradeForMatching,
): Promise<{
  matches: WfmTradeMatch[];
  priceOnly: WfmTradeMatch[];
  unpriced: boolean;
  leftOpen: string[];
}> {
  const none = { matches: [], priceOnly: [], unpriced: false, leftOpen: [] };
  if (trade.type !== "sale") return none;
  const rivenItems = items.filter((item) => item.parsed.riven);
  if (rivenItems.length === 0) return none;

  const fetched = await fetchMyContracts();
  if (!fetched) return none;
  if (!fetched.complete) {
    // A twin on a page that could not be read would make any pick a guess, and
    // its price could differ: neither close nor price on a partial view.
    log.info("[Matcher] Riven auctions only partly read; not matching rivens");
    return { ...none, unpriced: true, leftOpen: openNames(rivenItems) };
  }
  const { contracts } = fetched;

  const matches: WfmTradeMatch[] = [];
  const priceOnly: WfmTradeMatch[] = [];
  let leftOpen: string[] = [];
  const usedAuctionIds = new Set<string>();
  let unpriced = false;

  const weaponContracts = (weaponSlug: string | null) =>
    contracts.filter(
      (contract) =>
        !_recentlyClosedOrders.has(contract.id) &&
        !usedAuctionIds.has(contract.id) &&
        contract.weaponUrlName &&
        normalizeForSlug(contract.weaponUrlName) === weaponSlug,
    );
  const exactContracts = (sameWeapon: Contract[], suffixSlug: string | null) =>
    sameWeapon.filter(
      (contract) => contract.rivenSuffix && rivenSuffixKey(contract.rivenSuffix) === suffixSlug,
    );

  // Same-named auctions (same weapon and roll name) cannot be told apart from the
  // log: the listed rank may be stale or set above the riven's own, so nothing
  // else identifies the one sold. An auction of the weapon whose roll is unknown
  // may be the one sold as well, so it counts beside them. They are settled
  // together, before any item reserves an auction, so the order of items and
  // auctions changes nothing.
  interface TwinGroup {
    weapon: string | null;
    twins: Contract[];
    exactCount: number;
    unknownRoll: Contract[];
    items: PreparedTradeItem[];
  }
  const twinsOf = (item: PreparedTradeItem) => {
    const riven = item.parsed.riven;
    if (!riven) return null;
    const weapon = normalizeForSlug(riven.weapon);
    const sameWeapon = weaponContracts(weapon);
    const exact = exactContracts(sameWeapon, rivenSuffixKey(riven.suffix));
    if (exact.length === 0) return null;
    const unknownRoll = sameWeapon.filter(
      (contract) => !rivenSuffixKey(contract.rivenSuffix ?? ""),
    );
    const twins = [...exact, ...unknownRoll];
    return twins.length > 1 ? { weapon, twins, exactCount: exact.length, unknownRoll } : null;
  };
  const inTwinGroup = new Set<PreparedTradeItem>();
  const twinGroups = new Map<string, TwinGroup>();
  for (const item of rivenItems) {
    const found = twinsOf(item);
    if (!found || !item.parsed.riven) continue;
    const key = `${found.weapon}|${rivenSuffixKey(item.parsed.riven.suffix)}`;
    const group: TwinGroup = twinGroups.get(key) ?? { ...found, items: [] };
    group.items.push(item);
    inTwinGroup.add(item);
    twinGroups.set(key, group);
  }
  const demandOf = (group: TwinGroup) =>
    group.items.reduce((sum, item) => sum + Math.max(1, item.remaining), 0);
  // Every roll of a weapon may fall back on the same unknown-roll auctions, so
  // each group is checked alone and the weapon's groups together: two rolls
  // cannot both claim the one unknown auction.
  const unknownDemand = new Map<string | null, number>();
  for (const group of twinGroups.values()) {
    const excess = Math.max(0, demandOf(group) - group.exactCount);
    unknownDemand.set(group.weapon, (unknownDemand.get(group.weapon) ?? 0) + excess);
  }
  for (const group of twinGroups.values()) {
    const { twins, items: groupItems } = group;
    // Priced or not, no auction of a twin group is closed.
    leftOpen = [...leftOpen, ...openNames(groupItems)];
    const [first] = [...twins].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const sameAsk = twins.every((contract) => contract.platinum === first.platinum);
    // More units than auctions: some are not these auctions, so no price fits.
    const oversold =
      demandOf(group) > twins.length ||
      (group.unknownRoll.length > 0 &&
        (unknownDemand.get(group.weapon) ?? 0) > group.unknownRoll.length);
    for (const item of groupItems) {
      const { baseName } = item.parsed;
      const units = item.remaining;
      // Settled: the early return before the order lookup still happens.
      item.remaining = 0;
      if (!sameAsk || oversold) {
        unpriced = true;
        log.info(
          oversold
            ? `[Matcher] More "${baseName}" traded than auctions listed; not pricing it`
            : `[Matcher] Several "${baseName}" auctions ask different prices; not pricing it`,
        );
        continue;
      }
      log.info(`[Matcher] Several "${baseName}" auctions ask the same price; not closing one`);
      priceOnly.push({
        kind: "contract",
        orderId: first.id,
        itemName: baseName,
        itemUrlName: first.weaponUrlName,
        itemThumb: first.itemThumb,
        quantity: Math.max(1, units),
        platinum: rivenItems.length === 1 ? trade.platChange || first.platinum : first.platinum,
        askPlatinum: first.platinum,
        partner: trade.partner,
        type: trade.type,
      });
    }
  }

  for (const item of rivenItems) {
    const { baseName, riven } = item.parsed;
    if (!riven || inTwinGroup.has(item) || item.remaining < 1) continue;

    const sameWeapon = weaponContracts(normalizeForSlug(riven.weapon));
    const suffixSlug = rivenSuffixKey(riven.suffix);
    const [exact] = exactContracts(sameWeapon, suffixSlug);
    // A sole auction of the weapon stands in only when its roll is unknown: a
    // known roll that differs is another riven.
    const [sole] = sameWeapon;
    const soleFits =
      sameWeapon.length === 1 && (!suffixSlug || !rivenSuffixKey(sole.rivenSuffix ?? ""));
    const best = exact || (soleFits ? sole : null);
    if (!best) {
      log.info(
        `[Matcher] No riven auction matched "${baseName}" (${sameWeapon.length} for weapon)`,
      );
      continue;
    }

    usedAuctionIds.add(best.id);
    item.remaining = Math.max(0, item.remaining - 1);
    matches.push({
      kind: "contract",
      orderId: best.id,
      itemName: baseName,
      itemUrlName: best.weaponUrlName,
      itemThumb: best.itemThumb,
      quantity: 1,
      platinum: rivenItems.length === 1 ? trade.platChange || best.platinum : best.platinum,
      askPlatinum: best.platinum,
      partner: trade.partner,
      type: trade.type,
    });
  }
  return { matches, priceOnly, unpriced, leftOpen: [...new Set(leftOpen)] };
}

interface SetMatchResult {
  matches: WfmTradeMatch[];
  consumedCounts: ReadonlyMap<string, number>;
  blockedSlugs: ReadonlySet<string>;
}

async function matchSetOrders(
  candidateOrders: NormalisedOrder[],
  tradedCounts: Map<string, number>,
  trade: ParsedTradeForMatching,
): Promise<SetMatchResult> {
  const noMatch: SetMatchResult = {
    matches: [],
    consumedCounts: new Map(),
    blockedSlugs: new Set(),
  };
  if (tradedCounts.size < 2) return noMatch;

  const setOrders = new Map<string, NormalisedOrder[]>();
  for (const order of candidateOrders) {
    if (_recentlyClosedOrders.has(order.id)) continue;
    const slug = order.itemUrlName || "";
    if (!slug.endsWith("_set")) continue;
    const matchingOrders = setOrders.get(slug);
    if (matchingOrders) matchingOrders.push(order);
    else setOrders.set(slug, [order]);
  }
  if (setOrders.size === 0) return noMatch;

  const blockedSlugs = new Set<string>();
  const definitions = new Map<
    string,
    { kind: "set"; setSlug: string; parts: Array<{ slug: string; quantityInSet: number }> }
  >();
  for (const slug of tradedCounts.keys()) {
    const result = await wfmCatalog.resolveSetMembership(slug);
    if (result.kind === "unavailable") {
      blockedSlugs.add(slug);
    } else if (result.kind === "set") {
      for (const part of result.parts) blockedSlugs.delete(part.slug);
      if (setOrders.has(result.setSlug)) definitions.set(result.setSlug, result);
    }
  }

  const availableCounts = new Map(tradedCounts);
  const consumedCounts = new Map<string, number>();
  const matches: WfmTradeMatch[] = [];
  for (const definition of definitions.values()) {
    let setsCovered = Infinity;
    for (const part of definition.parts) {
      const have = availableCounts.get(part.slug) || 0;
      setsCovered = Math.min(setsCovered, Math.floor(have / part.quantityInSet));
    }
    if (!Number.isFinite(setsCovered) || setsCovered < 1) continue;

    const orders = setOrders.get(definition.setSlug) || [];
    const best = orders.sort((a, b) => (a.quantity || 1) - (b.quantity || 1))[0];
    if (!best) continue;

    const closeQty = closeableQuantity(best, setsCovered);
    if (closeQty < 1) {
      for (const part of definition.parts) blockedSlugs.add(part.slug);
      continue;
    }
    // Parts count as consumed only for the sets the listing really closes.
    for (const part of definition.parts) {
      const consumed = closeQty * part.quantityInSet;
      availableCounts.set(part.slug, (availableCounts.get(part.slug) || 0) - consumed);
      consumedCounts.set(part.slug, (consumedCounts.get(part.slug) || 0) + consumed);
    }
    matches.push({
      kind: "order",
      orderId: best.id,
      itemName: best.itemName || "(set)",
      itemUrlName: best.itemUrlName || null,
      itemThumb: best.itemThumb || null,
      quantity: closeQty,
      platinum: best.platinum || 0,
      perTrade: perTradeOf(best),
      partner: trade.partner,
      type: trade.type,
    });
  }

  return { matches, consumedCounts, blockedSlugs };
}

/** Closes a match once despite duplicate EE.log delivery. */
export async function closeMatchedOrder(match: WfmTradeMatch): Promise<boolean> {
  try {
    log.info(`[Matcher] Closing ${match.kind} ${match.orderId} (${match.itemName})`);
    if (match.kind === "contract") await wfmContracts.closeContract(match.orderId);
    else await wfmOrders.closeOrder(match.orderId, match.quantity);
    _recentlyClosedOrders.set(match.orderId, Date.now());
    log.info(`[Matcher] ${match.kind} ${match.orderId} closed successfully`);
    return true;
  } catch (err) {
    log.warn(`[Matcher] Failed to close order ${match.orderId}:`, String(err));
    return false;
  }
}
