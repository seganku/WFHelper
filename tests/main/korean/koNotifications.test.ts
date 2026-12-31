import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { setOverlayLocale } from "../../../ipc/overlayI18n";
import { setGameLocale } from "../../../services/gameLocale";
import * as itemDb from "../../../services/itemDatabase";
import {
  localizedTradeMatch,
  tradeNotificationText,
  whisperNotificationText,
} from "../../../services/korean/koNotifications";
import type { TradeMatchPayload } from "../../../config/shared/tradeMatch";

const SALE: TradeMatchPayload = {
  kind: "order",
  orderId: "o1",
  itemName: "Titania Prime Blueprint",
  itemUrlName: "titania_prime_blueprint",
  itemThumb: null,
  quantity: 1,
  platinum: 10,
  type: "sale",
  partner: "Buyer",
};

beforeAll(() => {
  itemDb.buildDatabase();
  setGameLocale("ko");
});

afterAll(() => {
  setGameLocale("en");
});

afterEach(() => {
  setOverlayLocale("en");
});

describe("Korean notification text", () => {
  it("keeps upstream's English text for the English UI", () => {
    expect(tradeNotificationText("closed", SALE)).toEqual({
      title: "Listing Closed",
      body: "Titania Prime Blueprint 10p with Buyer",
    });
    expect(whisperNotificationText("Buyer")).toEqual({
      title: "New in-game conversation",
      body: "from Buyer",
    });
  });

  it("adds the riven left open to the desktop text, in English and in Korean", () => {
    const open = { ...SALE, leftOpen: ["Rubico Visio-Critatis"] };
    expect(tradeNotificationText("closed", open).body).toBe(
      "Titania Prime Blueprint 10p with Buyer · Close manually: Rubico Visio-Critatis",
    );
    setOverlayLocale("ko");
    expect(tradeNotificationText("closed", open).body).toBe(
      "티타니아 프라임 설계도 10p · Buyer · 직접 마감하세요: Rubico Visio-Critatis",
    );
  });

  it("writes trade and whisper notifications in Korean for the Korean UI", () => {
    setOverlayLocale("ko");
    expect(tradeNotificationText("closed", SALE)).toEqual({
      title: "등록 마감됨",
      body: "티타니아 프라임 설계도 10p · Buyer",
    });
    expect(tradeNotificationText("detected", { ...SALE, quantity: 3 }).title).toBe("거래 완료");
    expect(whisperNotificationText("Buyer")).toEqual({
      title: "새 귓속말",
      body: "보낸 사람: Buyer",
    });
  });

  it("names the toast's item in the game language", () => {
    expect(localizedTradeMatch(SALE).itemName).toBe("티타니아 프라임 설계도");
    const unknown = { ...SALE, itemName: "Not An Item" };
    expect(localizedTradeMatch(unknown)).toBe(unknown);
  });

  it("localizes each item in a multi-item trade", () => {
    const multi: TradeMatchPayload = {
      ...SALE,
      itemName: "Titania Prime Blueprint, 2x Lith C15 Relic",
      items: [
        { name: "Titania Prime Blueprint", quantity: 1 },
        { name: "Lith C15 Relic", quantity: 2 },
      ],
    };
    expect(localizedTradeMatch(multi).itemName).toBe("티타니아 프라임 설계도, 2x 리스 C15 성유물");
    setOverlayLocale("ko");
    expect(tradeNotificationText("closed", multi).body).toBe(
      "티타니아 프라임 설계도, 2x 리스 C15 성유물 10p · Buyer",
    );
  });
});

describe("relic names in trade toasts and notifications", () => {
  const RELIC: TradeMatchPayload = { ...SALE, itemName: "Lith C15 Relic", platinum: 30 };
  const SUMMARY: TradeMatchPayload = { ...SALE, itemName: "Neo C12 Relic +2", platinum: 30 };

  afterEach(() => {
    setGameLocale("ko");
  });

  it("keeps relics in English when the game is English, whatever the UI language", () => {
    setGameLocale("en");
    expect(localizedTradeMatch(RELIC).itemName).toBe("Lith C15 Relic");
    expect(localizedTradeMatch(SUMMARY).itemName).toBe("Neo C12 Relic +2");
    setOverlayLocale("ko");
    expect(tradeNotificationText("closed", RELIC).body).toBe("Lith C15 Relic 30p · Buyer");
  });

  it("spells relics in Korean when the game is Korean", () => {
    setGameLocale("ko");
    expect(localizedTradeMatch(RELIC).itemName).toBe("리스 C15 성유물");
    expect(localizedTradeMatch(SUMMARY).itemName).toBe("네오 C12 성유물 +2");
  });
});
