import type { TradeMatchPayload, TradeNotificationStatus } from "./tradeMatch";

// The tuple is the source of both the union and the runtime guard that revives
// persisted rows, so a new kind cannot compile while silently failing to load.
export const NOTIFICATION_KINDS = ["trade", "message", "world", "app"] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

// Main trims the stored log to this and the renderer trims its live list to the
// same number, so what the badge counts matches what a reload returns.
export const NOTIFICATION_LOG_MAX_ENTRIES = 200;

export interface NotificationEntry {
  id: string;
  /** ISO timestamp; the renderer formats it so a language switch repaints it. */
  at: string;
  kind: NotificationKind;
  title: string;
  body: string;
}

// Producers the channel layer routes. "test" labels a webhook test fire, which
// is why it is the one source missing from ROUTABLE_NOTIFICATION_SOURCES.
export const NOTIFICATION_SOURCES = [
  "worldState",
  "arbiSchedule",
  "whisper",
  "tradeToast",
  "marketAlerts",
  "test",
  "inventorySelections",
  "customTimers",
] as const;

export type NotificationSource = (typeof NOTIFICATION_SOURCES)[number];

/** The sources with a producer today; the settings grid lists exactly these. */
export const ROUTABLE_NOTIFICATION_SOURCES = [
  "worldState",
  "arbiSchedule",
  "whisper",
  "tradeToast",
  "marketAlerts",
  "inventorySelections",
  "customTimers",
] as const;

export type RoutableNotificationSource = (typeof ROUTABLE_NOTIFICATION_SOURCES)[number];

/** Longest notification body the history keeps; a sender that wants its whole
 *  text listed there keeps within it. */
export const NOTIFICATION_BODY_MAX_CHARS = 500;

/** Whether a dispatch for a source would reach anyone right now: "gameGated"
 *  when only the "while Warframe is running" gate stops the desktop toast,
 *  "unsupported" when the system has no desktop notifications and no webhook
 *  would carry it, "notRouted" when the routing sends it nowhere. */
export type DispatchReach = "delivers" | "gameGated" | "unsupported" | "notRouted";

export const WEBHOOK_CHANNELS = ["discord", "generic"] as const;

export type WebhookChannel = (typeof WEBHOOK_CHANNELS)[number];

export interface SourceChannelToggles {
  native: boolean;
  webhook: boolean;
}

// Webhooks are opt-in: a producer routes to one only after the user saves a URL.
export const DEFAULT_SOURCE_CHANNELS: Readonly<Record<NotificationSource, SourceChannelToggles>> = {
  worldState: { native: true, webhook: false },
  arbiSchedule: { native: true, webhook: false },
  whisper: { native: true, webhook: false },
  tradeToast: { native: true, webhook: false },
  marketAlerts: { native: true, webhook: false },
  test: { native: false, webhook: true },
  inventorySelections: { native: true, webhook: false },
  customTimers: { native: true, webhook: false },
};

export interface WebhookStatus {
  configured: boolean;
  /** Scheme, host and the last four characters; the URL itself stays in main. */
  masked: string;
}

export interface NotificationChannelState {
  webhooks: Record<WebhookChannel, WebhookStatus>;
  /** Optional per-source Discord webhook overrides; falls back to `webhooks.discord`. */
  discordSourceWebhooks?: Partial<Record<RoutableNotificationSource, WebhookStatus>>;
  sources: Record<NotificationSource, SourceChannelToggles>;
  /** Opt-in gate on desktop delivery only; webhooks keep firing either way. */
  nativeOnlyWhileGameRunning: boolean;
  /** Discord user the Discord webhook pings; empty pings nobody. */
  discordPingUserId: string;
}

export type WebhookUrlError = "empty" | "invalid-url" | "not-https" | "blocked-host" | "dns-failed";

export type SetWebhookResult =
  | { ok: true; state: NotificationChannelState }
  | { ok: false; error: WebhookUrlError };

export type SetDiscordPingResult =
  | { ok: true; state: NotificationChannelState }
  | { ok: false; error: "invalid-user-id" };

/** Coarse on purpose: a raw transport error could carry the webhook URL. */
export type WebhookTestError = "not-configured" | "blocked-url" | "failed";

export type WebhookTestResult = { ok: true } | { ok: false; error: WebhookTestError };

const WEBHOOK_CHANNEL_SET: ReadonlySet<string> = new Set<string>(WEBHOOK_CHANNELS);
const NOTIFICATION_SOURCE_SET: ReadonlySet<string> = new Set<string>(NOTIFICATION_SOURCES);
const ROUTABLE_NOTIFICATION_SOURCE_SET: ReadonlySet<string> = new Set<string>(
  ROUTABLE_NOTIFICATION_SOURCES,
);

export function isWebhookChannel(value: unknown): value is WebhookChannel {
  return typeof value === "string" && WEBHOOK_CHANNEL_SET.has(value);
}

export function isNotificationSource(value: unknown): value is NotificationSource {
  return typeof value === "string" && NOTIFICATION_SOURCE_SET.has(value);
}

export function isRoutableNotificationSource(value: unknown): value is RoutableNotificationSource {
  return typeof value === "string" && ROUTABLE_NOTIFICATION_SOURCE_SET.has(value);
}

// English on purpose: history entries are stored, and a translated string would
// freeze in whatever language wrote it. These mirror the toast status labels.
const TRADE_STATUS_TITLES: Record<TradeNotificationStatus, string> = {
  closed: "Listing Closed",
  "no-match": "No Listing Matched",
  // A failed lookup reads the same to the user; only the rep offer tells them apart.
  "match-failed": "No Listing Matched",
  "close-failed": "Closing Failed",
  detected: "Trade Finished",
  "price-low": "Below Listed Price",
};

export function tradeNotificationTitle(
  status: TradeNotificationStatus,
  type?: TradeMatchPayload["type"],
  includeListingSide = false,
): string {
  if (status === "closed" && includeListingSide) {
    if (type === "purchase") return "Buy Listing Closed";
    if (type === "sale") return "Sell Listing Closed";
  }
  return TRADE_STATUS_TITLES[status] ?? TRADE_STATUS_TITLES.detected;
}

export function tradeNotificationBody(match: TradeMatchPayload): string {
  const quantity = match.quantity > 1 ? `${match.quantity}x ` : "";
  const priced = (match.type === "sale" || match.type === "purchase") && match.platinum > 0;
  const platinum = priced ? ` ${match.platinum}p` : "";
  const partner = match.partner ? ` with ${match.partner}` : "";
  // English here by design: the Korean text lives with the main-process messages.
  const leftOpen = match.leftOpen?.length ? ` · Close manually: ${match.leftOpen.join(", ")}` : "";
  return `${quantity}${match.itemName}${platinum}${partner}${leftOpen}`;
}
