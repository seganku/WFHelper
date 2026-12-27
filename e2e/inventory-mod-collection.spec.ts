import { test, expect } from "@playwright/test";

import {
  closeElectronTestHarness,
  launchElectronTestHarness,
  openView,
  type ElectronTestHarness,
} from "./electronTestHarness";

const SYNTH_DECONSTRUCT = "/Lotus/Upgrades/Mods/Sets/Synth/SentinelSynthDeconstructMod";
const SERRATION = "/Lotus/Upgrades/Mods/Rifle/WeaponDamageAmountMod";
const RHINO_PRIME = "/Lotus/Powersuits/Rhino/RhinoPrime";
const ORTHOS_PRIME = "/Lotus/Weapons/Tenno/Melee/Polearms/PrimePolearmWeapon";
const CUNNING = "/Lotus/Upgrades/Mods/OrokinChallenge/OrokinChallengeModCunning";
const CUNNING_ID = "56d98fb106c56f106079481b";
const BRATON_PRIME = "/Lotus/Weapons/Tenno/Rifle/BratonPrime";

function inventory() {
  return {
    Suits: [
      {
        ItemType: RHINO_PRIME,
        Configs: [{ Upgrades: [SERRATION] }, {}, { Upgrades: [SERRATION] }],
      },
    ],
    LongGuns: [
      { ItemType: BRATON_PRIME, Configs: [{ Upgrades: [CUNNING_ID] }, { Upgrades: [SERRATION] }] },
    ],
    Melee: [{ ItemType: ORTHOS_PRIME, Configs: [{ Upgrades: [CUNNING] }] }],
    Upgrades: [
      {
        ItemType: CUNNING,
        ItemId: { $oid: CUNNING_ID },
        UpgradeFingerprint: JSON.stringify({ lvl: 5 }),
      },
    ],
    RawUpgrades: [
      { ItemType: SYNTH_DECONSTRUCT, ItemCount: 1 },
      { ItemType: SERRATION, ItemCount: 2 },
      { ItemType: CUNNING, ItemCount: 1 },
    ],
  };
}

async function visibleNames(page: ElectronTestHarness["page"]): Promise<string[]> {
  return page
    .locator(".item-name")
    .evaluateAll((els) => els.map((el) => el.textContent?.trim() ?? ""));
}

type Page = ElectronTestHarness["page"];

async function setViewMode(page: Page, mode: "cards" | "list"): Promise<void> {
  await openView(page, "settings");
  await page.locator('[data-tour-tab="appearance"]').click();
  await page.locator('[data-appearance-tab="theme"]').click();
  await page.locator(`[data-inventory-view-mode] [data-segment-value="${mode}"]`).click();
  await openView(page, "inventory");
}

/** The tests share one app, so each starts by choosing its own ownership, set and view. */
async function showMods(
  page: Page,
  {
    ownership,
    set = "",
    mode = "cards",
  }: { ownership: string; set?: string; mode?: "cards" | "list" },
): Promise<void> {
  await setViewMode(page, mode);
  await page.locator('[data-tour-tab="mods"]').click();
  await expect(page.locator("[data-mod-collection-bar]")).toBeVisible({ timeout: 15_000 });
  const clear = page.locator("[data-mod-filter-clear]");
  if ((await clear.count()) > 0) await clear.click();
  await page.locator(`[data-mod-group="collection"] [data-segment-value="${ownership}"]`).click();
  await expect(
    page.locator(`[data-mod-group="collection"] [data-segment-value="${ownership}"]`),
  ).toHaveAttribute("aria-pressed", "true");
  if (set) await page.locator('[data-mod-filter="set"]').selectOption(set);
}

test.describe("Inventory mod collection", () => {
  // One Electron app serves every test, so they run in order.
  test.describe.configure({ mode: "serial" });
  test.setTimeout(180_000);

  let harness: ElectronTestHarness | undefined;

  test.beforeAll(async () => {
    harness = await launchElectronTestHarness("wfh-mod-collection-", { inventory: inventory() });
    await harness.page.locator('#sidebar [data-view="inventory"]').click();
  });

  test.afterAll(async () => {
    await closeElectronTestHarness(harness);
  });

  test("groups the mod filters under labelled headings", async () => {
    const page = harness!.page;
    await showMods(page, { ownership: "owned" });
    for (const group of ["collection", "mod", "source"]) {
      await expect(page.locator(`[data-mod-group="${group}"] legend`)).toBeVisible();
    }
  });

  test("lists only owned mods until the collection widens", async () => {
    const page = harness!.page;
    await showMods(page, { ownership: "owned" });
    await expect
      .poll(async () => (await visibleNames(page)).sort())
      .toEqual(["Cunning Drift", "Cunning Drift", "Serration", "Synth Deconstruct"]);
  });

  test("a set shows the whole set, owned or not, with progress", async ({
    browserName: _browserName,
  }, testInfo) => {
    const page = harness!.page;
    await showMods(page, { ownership: "all", set: "Synth" });

    await expect
      .poll(async () => (await visibleNames(page)).sort())
      .toEqual(["Synth Charge", "Synth Deconstruct", "Synth Fiber", "Synth Reflex"]);
    await expect(page.locator("[data-mod-set-progress]")).toHaveText("Synth set: 1 of 4 owned");
    await expect(page.locator("[data-card-missing]")).toHaveCount(3);
    // Card art is lazy; wait for it so the screenshot shows the real cards.
    await expect
      .poll(() =>
        page
          .locator(".item-card .item-img")
          .evaluateAll((els) => els.every((el) => (el as HTMLImageElement).complete)),
      )
      .toBe(true);
    await page.screenshot({ path: testInfo.outputPath("mod-collection-synth.png") });

    await page.locator('[data-mod-group="collection"] [data-segment-value="missing"]').click();
    await expect
      .poll(async () => (await visibleNames(page)).sort())
      .toEqual(["Synth Charge", "Synth Fiber", "Synth Reflex"]);
  });

  test("source and planet narrow the list, and Clear resets them", async () => {
    const page = harness!.page;
    await showMods(page, { ownership: "all", set: "Synth" });
    await page.locator('[data-mod-filter="source"]').selectOption("bounty");
    await page.locator('[data-mod-filter="place"]').selectOption("Venus");
    const names = await visibleNames(page);
    expect(names.length).toBeGreaterThan(0);
    expect(names).toContain("Synth Reflex");

    await page.locator("[data-mod-filter-clear]").click();
    await expect(page.locator('[data-mod-filter="set"]')).toHaveValue("");
    await expect(page.locator("[data-mod-filter-clear]")).toHaveCount(0);
    await expect.poll(async () => (await visibleNames(page)).length).toBeGreaterThan(100);
  });

  test("a missing mod opens its details, drop locations included", async () => {
    const page = harness!.page;
    await showMods(page, { ownership: "all", set: "Synth" });
    const card = page.locator(".item-card").filter({ hasText: "Synth Reflex" });
    await card.hover();
    await card.locator(".expand-link").click();

    const detail = page.locator("[data-item-detail]");
    await expect(detail).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".detail-panel")).toContainText("Orb Vallis");
    await page.locator("[data-item-detail] .detail-close").click();
    await expect(detail).toHaveCount(0);
  });

  test("an equipped mod lists the gear holding it behind a button", async ({
    browserName: _browserName,
  }, testInfo) => {
    const page = harness!.page;
    await showMods(page, { ownership: "owned" });
    const open = async (name: string) => {
      const card = page.locator(".item-card").filter({ hasText: name });
      await card.hover();
      await card.locator(".expand-link").click();
      await expect(page.locator("[data-item-detail]")).toBeVisible({ timeout: 15_000 });
    };
    const toggle = page.locator("[data-equipped-on-toggle]");

    await open("Serration");
    await expect(toggle).toHaveText("Equipped on (2)");
    await toggle.click();
    const rows = (kind: string) => page.locator(`[data-equipped-on-group="${kind}"] li`);
    await expect(rows("warframes")).toHaveText(/Rhino Prime\s*A, C/);
    await expect(rows("weapons")).toHaveText(/Braton Prime\s*B/);
    await page.screenshot({ path: testInfo.outputPath("mod-equipped-on.png") });

    await page.keyboard.press("Escape");
    await expect(page.locator("[data-equipped-on]")).toHaveCount(0);
    await expect(toggle).toBeVisible();
    await page.locator("[data-item-detail] .detail-close").click();

    await open("Synth Deconstruct");
    await expect(toggle).toHaveCount(0);
    await page.locator("[data-item-detail] .detail-close").click();
  });

  test("the same mod at another rank lists only its own gear", async () => {
    const page = harness!.page;
    await showMods(page, { ownership: "owned" });
    const cards = page.locator(".item-card").filter({ hasText: "Cunning Drift" });
    await expect(cards).toHaveCount(2);
    const seen: Record<string, string> = {};
    for (const index of [0, 1]) {
      await cards.nth(index).hover();
      await cards.nth(index).locator(".expand-link").click();
      await page.locator("[data-equipped-on-toggle]").click();
      const rank = await page
        .locator("[data-equipped-on-rank]")
        .getAttribute("data-equipped-on-rank");
      const rows = page.locator("[data-equipped-on] li span:first-child");
      seen[rank ?? ""] = (await rows.allTextContents()).join("|");
      await page.locator("[data-item-detail] .detail-close").click();
    }
    expect(seen).toEqual({ "0": "Orthos Prime", "5": "Braton Prime" });
  });

  test("list rows show a muted zero for missing mods", async ({
    browserName: _browserName,
  }, testInfo) => {
    const page = harness!.page;
    await showMods(page, { ownership: "all", set: "Synth", mode: "list" });
    await expect(page.locator("[data-inventory-list]")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("[data-owned-zero]")).toHaveCount(3);
    await page.screenshot({ path: testInfo.outputPath("mod-collection-list.png") });
    await setViewMode(page, "cards");
  });

  test("the choice survives a reload", async () => {
    const page = harness!.page;
    await showMods(page, { ownership: "missing" });
    await page.reload();
    await expect(page.locator("#sidebar")).toBeVisible({ timeout: 90_000 });
    await page.locator('#sidebar [data-view="inventory"]').click();
    await page.locator('[data-tour-tab="mods"]').click();
    await expect(
      page.locator('[data-mod-group="collection"] [data-segment-value="missing"]'),
    ).toHaveAttribute("aria-pressed", "true");
  });
});
