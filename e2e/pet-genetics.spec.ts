import { test, expect, type Page } from "@playwright/test";

import {
  closeElectronTestHarness,
  launchElectronTestHarness,
  type ElectronTestHarness,
} from "./electronTestHarness";

const SUNIKA = "/Lotus/Types/Game/KubrowPet/HunterKubrowPetPowerSuit";
const COLORS = "/Lotus/Types/Game/KubrowPet/Colors";
const PATTERNS = "/Lotus/Types/Game/KubrowPet/Patterns";
const BODY_TYPES = "/Lotus/Types/Game/KubrowPet/BodyTypes";

function dominantTraits() {
  return {
    BaseColor: `${COLORS}/KubrowPetColorMundaneA`,
    SecondaryColor: `${COLORS}/KubrowPetColorMundaneB`,
    TertiaryColor: `${COLORS}/KubrowPetColorMidB`,
    AccentColor: `${COLORS}/KubrowPetColorVibrantG`,
    EyeColor: `${COLORS}/KubrowPetColorEyesG`,
    FurPattern: `${PATTERNS}/KubrowPetPatternA`,
    BodyType: `${BODY_TYPES}/KubrowPetThinBodyType`,
    Personality: SUNIKA,
  };
}

function recessiveTraits() {
  return {
    BaseColor: `${COLORS}/KubrowPetColorVibrantA`,
    SecondaryColor: `${COLORS}/KubrowPetColorMundaneD`,
    TertiaryColor: `${COLORS}/KubrowPetColorMundaneF`,
    AccentColor: `${COLORS}/KubrowPetColorMidE`,
    EyeColor: `${COLORS}/KubrowPetColorEyesB`,
    FurPattern: `${PATTERNS}/KubrowPetPatternC`,
    BodyType: `${BODY_TYPES}/KubrowPetRegularBodyType`,
    Personality: SUNIKA,
  };
}

function inventory() {
  return {
    Suits: [],
    // A plain Kubrow carries no ModularParts; the genetics live in Details.
    KubrowPets: [
      {
        ItemType: SUNIKA,
        ItemId: { $oid: "0000feed0000feed0000feed" },
        XP: 0,
        Details: {
          Name: "Fixture Kubrow",
          IsPuppy: false,
          HasCollar: true,
          PrintsRemaining: 2,
          Status: "STATUS_STASIS",
          HatchDate: { $date: { $numberLong: "1700000000000" } },
          IsMale: true,
          Size: 1.0625,
          DominantTraits: dominantTraits(),
          RecessiveTraits: recessiveTraits(),
        },
      },
    ],
    KubrowPetPrints: [
      {
        ItemType: "/Lotus/Types/Game/KubrowPet/ImprintedTraitPrint",
        ItemId: { $oid: "0000cafe0000cafe0000cafe" },
        Name: "Fixture Kubrow",
        IsMale: true,
        Size: 1.0625,
        DominantTraits: dominantTraits(),
        RecessiveTraits: recessiveTraits(),
      },
    ],
  };
}

test.describe("pet genetics", () => {
  test.setTimeout(180_000);

  let harness: ElectronTestHarness | undefined;

  test.beforeAll(async () => {
    harness = await launchElectronTestHarness("wfh-pets-", { inventory: inventory() });
    await harness.page.locator('#sidebar [data-view="inventory"]').click();
    await harness.page.locator('[data-tour-tab="equipment"]').click();
    await expect(harness.page.locator(".item-card").first()).toBeVisible({ timeout: 20_000 });
  });

  test.afterAll(async () => {
    await closeElectronTestHarness(harness);
  });

  // Item names are localized, so the card is found by its internal name and the
  // identity check is the modal's data-pet-species instead of the rendered label.
  async function openKubrowDetails(page: Page) {
    const card = page.locator(`[data-inventory-card="${SUNIKA}"]`);
    await expect(card).toHaveCount(1, { timeout: 15_000 });
    await card.click();
    const panel = page.locator("[data-orderbook-panel]");
    await expect(panel).toBeVisible({ timeout: 15_000 });
    await panel.locator('[data-inspector-tab="details"]').click();
    return panel;
  }

  test("shows a hatched Kubrow as a companion row", async () => {
    const page = harness!.page;
    const panel = await openKubrowDetails(page);
    await expect(panel.locator("[data-pet-genetics]")).toHaveAttribute("data-pet-species", SUNIKA);
    await expect(panel.locator("[data-detail-category]")).toHaveAttribute(
      "data-detail-category",
      "companions",
    );
    await page.locator("[data-orderbook-close]").click();
  });

  test("renders the genetics with colour swatches and the stored imprint", async () => {
    const page = harness!.page;
    const panel = await openKubrowDetails(page);

    const genetics = panel.locator("[data-pet-genetics]");
    await expect(genetics).toBeVisible({ timeout: 15_000 });
    await expect(genetics.locator("[data-pet-instance]")).toHaveCount(1);
    expect(await genetics.locator("[data-pet-swatch]").count()).toBeGreaterThanOrEqual(4);
    await expect(genetics.locator("[data-pet-imprint]")).toHaveCount(1);

    await page.locator("[data-orderbook-close]").click();
  });
});
