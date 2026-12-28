import type { TradeEvent, TradeType } from "./statsTypes";

export interface TradeMatchPayload {
  /** Regular market order, or a riven auction (closed through a different route). */
  kind: "order" | "contract";
  orderId: string;
  itemName: string;
  itemUrlName: string | null;
  itemThumb: string | null;
  quantity: number;
  platinum: number;
  /** Order matches: items one `platinum` buys. `quantity` counts items, `platinum` prices a bundle. */
  perTrade?: number;
  /** What the listing asks per unit when `platinum` carries the trade's price instead. */
  askPlatinum?: number;
  partner: string;
  type: TradeType;
  /** "price-low" only: what the matched listings ask in total. */
  listedPlatinum?: number;
  /** Rivens of the trade whose auctions stayed open and need closing by hand. */
  leftOpen?: string[];
  /** Individual items for a multi-item trade or listing summary. */
  items?: Array<{ name: string; quantity: number }>;
}

/** Listing closed, nothing matched, close rejected, lookup threw, or never checked. */
export type TradeNotificationStatus =
  | "closed"
  | "no-match"
  | "match-failed"
  | "close-failed"
  | "detected"
  // The dialog offers less than the listings ask, before accepting.
  | "price-low";

export function formatTradeItems(items: ReadonlyArray<{ name: string; quantity: number }>): string {
  return items
    .map(({ name, quantity }) => `${quantity > 1 ? `${quantity}x ` : ""}${name}`)
    .join(", ");
}

/** Toast content for however many listings one trade closed. */
export function summarizeMatches(
  matches: TradeMatchPayload[],
  tradePlatinum: number,
): TradeMatchPayload | null {
  const first = matches[0];
  if (!first) return null;
  const items = matches.map((match) => ({ name: match.itemName, quantity: match.quantity }));
  return {
    ...first,
    ...(items.length > 1 ? { itemName: formatTradeItems(items), quantity: 1, items } : {}),
    platinum: tradePlatinum,
  };
}

export interface TradeRepOffer {
  partner: string;
  hotkey: string;
}

export function resolveRepOffer(
  match: TradeMatchPayload | null | undefined,
  status: TradeNotificationStatus,
  options: { enabled: boolean; hotkey: string },
): TradeRepOffer | null {
  if (!options.enabled) return null;
  const hotkey = String(options.hotkey || "").trim();
  if (!hotkey) return null;
  if (!match || status === "price-low") return null;
  const partner = String(match.partner || "").trim();
  if (!partner) return null;
  return { partner, hotkey };
}

/** Toast content when no listing closed. */
export function summarizeTrade(trade: TradeEvent): TradeMatchPayload {
  const sideItems = trade.items.filter((item) => {
    if (trade.type === "trade") return item.displayName.toLowerCase() !== "platinum";
    return trade.type === "sale" ? item.direction === "given" : item.direction === "received";
  });
  const items = sideItems.length > 0 ? sideItems : trade.items;
  const first = items[0];
  const itemList = items.map((item) => ({ name: item.displayName, quantity: item.count }));
  return {
    kind: "order",
    orderId: "",
    itemName: first ? (items.length > 1 ? formatTradeItems(itemList) : first.displayName) : "Trade",
    itemUrlName: first?.wfmSlug ?? null,
    itemThumb: first?.wfmThumb ?? null,
    quantity: items.length > 1 ? 1 : (first?.count ?? 1),
    platinum: trade.platChange,
    partner: trade.partner ?? "",
    type: trade.type,
    ...(items.length > 1 ? { items: itemList } : {}),
  };
}
