import ctx from "./context";
import * as tradeNotificationIpc from "./tradeNotificationIpc";
import { sendDesktopNotificationRaw } from "./worldStateIpc";
import { withScope } from "../services/logger";
import * as tradeTracker from "../services/tradeTracker";
import * as tradeWfmMatcher from "../services/tradeWfmMatcher";
import * as wfmSession from "../services/wfmSession";
import type { ParsedLogTrade } from "../services/eeLogMonitor";
import { isTradeNotificationOverlayEnabled } from "../config/runtime/overlaySettings";
import { TRADE_RECORDED } from "../config/shared/ipcChannels";
import { tradeNotificationText } from "../services/korean/koNotifications";
import { summarizeMatches, summarizeTrade } from "../config/shared/tradeMatch";
import type { TradeMatchPayload, TradeNotificationStatus } from "../config/shared/tradeMatch";

const log = withScope("tradeWorkflow");

export function handleConfirmedTrade(trade: ParsedLogTrade): void {
  const event = tradeTracker.recordTradeFromLog(trade);
  if (!event) return;

  const win = ctx.mainWindow;
  if (win && !win.isDestroyed()) {
    win.webContents.send(TRADE_RECORDED, { trade: event, wfmMatches: [] });
  }

  void (async () => {
    // The in-game toast is what records history and raises the OS notification,
    // so with the toast switched off this path owns the desktop notification.
    const notify = (
      status: TradeNotificationStatus,
      match?: TradeMatchPayload | null,
      leftOpen: string[] = [],
    ) => {
      const tradeSummary = summarizeTrade(event);
      const payload = {
        ...(match ?? tradeSummary),
        ...(tradeSummary.items
          ? { itemName: tradeSummary.itemName, quantity: 1, items: tradeSummary.items }
          : {}),
        ...(leftOpen.length > 0 ? { leftOpen } : {}),
      };
      if (isTradeNotificationOverlayEnabled(ctx.overlaySettings)) {
        tradeNotificationIpc.showTradeNotification(payload, status);
        return;
      }
      if (!ctx.overlaySettings.tradeDesktopNotificationsEnabled) return;
      const { title, body } = tradeNotificationText(status, payload);
      sendDesktopNotificationRaw(title, body, "trade");
    };

    const wfmOnly = ctx.overlaySettings.tradeNotificationsWfmOnly;
    const autoClose = ctx.overlaySettings.autoCloseWfmOrders;
    if ((!autoClose && !wfmOnly) || !wfmSession.getToken()) {
      if (!wfmOnly) notify("detected");
      else log.info("[Trade] WFM-only notification skipped: not signed in");
      return;
    }

    try {
      const { matches, priceOnly, leftOpen } =
        await tradeWfmMatcher.matchTradeToOrdersWithCoverage(trade);
      if (wfmOnly && matches.length === 0 && priceOnly.length === 0) return;
      if (!autoClose) {
        notify(
          "detected",
          summarizeMatches([...matches, ...priceOnly], event.platChange),
          leftOpen,
        );
        return;
      }
      if (matches.length === 0) {
        notify(wfmOnly && priceOnly.length > 0 ? "detected" : "no-match", null, leftOpen);
        return;
      }

      const closed: TradeMatchPayload[] = [];
      for (const match of matches) {
        if (await tradeWfmMatcher.closeMatchedOrder(match)) closed.push(match);
      }
      if (closed.length === 0) {
        notify("close-failed", matches[0], leftOpen);
        return;
      }

      tradeTracker.markTradeWfmClosed(event.id);

      if (win && !win.isDestroyed()) {
        win.webContents.send(TRADE_RECORDED, {
          trade: { ...event, wfmClosed: true },
          wfmMatches: closed,
        });
      }

      notify("closed", summarizeMatches(closed, event.platChange), leftOpen);
    } catch (err) {
      log.warn("[Trade] Listing lookup or auto-close error:", String(err));
      if (!wfmOnly) notify("match-failed");
    }
  })();
}
