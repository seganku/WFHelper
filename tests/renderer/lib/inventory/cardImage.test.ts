import { describe, expect, it } from "vitest";

import {
  buildWikiImageFallbacks,
  wikiModArtFallbackUrl,
} from "../../../../src/lib/deImageFallback.js";
import { buildItemImageCandidates } from "../../../../src/lib/inventory/cardImage.js";

describe("wikiModArtFallbackUrl", () => {
  it("builds direct Special:FilePath URLs for Mods and Arcanes", () => {
    expect(wikiModArtFallbackUrl({ name: "Caustic Strike", category: "Mod" })).toBe(
      "https://wiki.warframe.com/w/Special:FilePath/CausticStrikeMod.png",
    );
    expect(wikiModArtFallbackUrl({ name: "Caustic Strike", category: "Mods" })).toBe(
      "https://wiki.warframe.com/w/Special:FilePath/CausticStrikeMod.png",
    );
    expect(wikiModArtFallbackUrl({ name: "Arcane Thermodynamic", category: "Arcane" })).toBe(
      "https://wiki.warframe.com/w/Special:FilePath/ArcaneThermodynamic.png",
    );
    expect(wikiModArtFallbackUrl({ name: "Arcane Thermodynamic", category: "Arcanes" })).toBe(
      "https://wiki.warframe.com/w/Special:FilePath/ArcaneThermodynamic.png",
    );
  });

  it("returns null for non-mod/non-arcane items or empty names", () => {
    expect(wikiModArtFallbackUrl({ name: "Braton Prime", category: "Primary" })).toBeNull();
    expect(wikiModArtFallbackUrl({ name: "", category: "Mod" })).toBeNull();
  });
});

describe("buildWikiImageFallbacks", () => {
  it("indexes Wiki fallbacks by mirror URL and lowercased English name", () => {
    const db = {
      "/mod/caustic": {
        name: "Caustic Strike",
        category: "Mod",
        imageUrl: "https://assets.wfhelper.com/icons/caustic.png",
      },
      "/arcane/thermo": {
        name: "Arcane Thermodynamic",
        category: "Arcane",
        imageUrl: "https://assets.wfhelper.com/icons/thermo.png",
      },
      "/weapon/braton": {
        name: "Braton Prime",
        category: "Primary",
        imageUrl: "https://assets.wfhelper.com/icons/braton.png",
      },
    };
    const fallbacks = buildWikiImageFallbacks(db);
    expect(fallbacks.byUrl.get("https://assets.wfhelper.com/icons/caustic.png")).toBe(
      "https://wiki.warframe.com/w/Special:FilePath/CausticStrikeMod.png",
    );
    expect(fallbacks.byName.get("arcane thermodynamic")).toBe(
      "https://wiki.warframe.com/w/Special:FilePath/ArcaneThermodynamic.png",
    );
    expect(fallbacks.byUrl.has("https://assets.wfhelper.com/icons/braton.png")).toBe(false);
  });
});

describe("buildItemImageCandidates", () => {
  it("orders primary src, fallbackSrc, Wiki fallback, and DE CDN fallback without duplicates", () => {
    const deFallbacks = new Map([
      [
        "https://assets.wfhelper.com/icons/caustic.png",
        "https://content.warframe.com/PublicExport/Lotus/Interface/Caustic.png",
      ],
    ]);
    const wikiFallbacks = buildWikiImageFallbacks({
      "/mod/caustic": {
        name: "Caustic Strike",
        category: "Mod",
        imageUrl: "https://assets.wfhelper.com/icons/caustic.png",
      },
    });
    const candidates = buildItemImageCandidates({
      src: "https://warframe.market/static/assets/caustic_thumb.png",
      fallbackSrc: "https://assets.wfhelper.com/icons/caustic.png",
      alt: "Caustic Strike",
      auditKey: "Caustic Strike",
      deFallbacks,
      wikiFallbacks,
    });
    expect(candidates).toEqual([
      "https://warframe.market/static/assets/caustic_thumb.png",
      "https://assets.wfhelper.com/icons/caustic.png",
      "https://wiki.warframe.com/w/Special:FilePath/CausticStrikeMod.png",
      "https://content.warframe.com/PublicExport/Lotus/Interface/Caustic.png",
    ]);
  });

  it("still resolves the Wiki fallback by auditKey when src and fallbackSrc are null", () => {
    const wikiFallbacks = buildWikiImageFallbacks({
      "/arcane/thermo": {
        name: "Arcane Thermodynamic",
        category: "Arcane",
        imageUrl: null,
      },
    });
    const candidates = buildItemImageCandidates({
      src: null,
      fallbackSrc: null,
      alt: "Localized Name",
      auditKey: "Arcane Thermodynamic",
      deFallbacks: new Map(),
      wikiFallbacks,
    });
    expect(candidates).toEqual([
      "https://wiki.warframe.com/w/Special:FilePath/ArcaneThermodynamic.png",
    ]);
  });
});
