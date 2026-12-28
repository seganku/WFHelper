import { describe, expect, it } from "vitest";

import {
  buildItemImageCandidates,
  itemImageFirstSource,
} from "../../../src/lib/inventory/cardImage.js";

const EMPTY_DE = new Map<string, string>();
const EMPTY_WIKI = { byUrl: new Map<string, string>(), byName: new Map<string, string>() };

describe("buildItemImageCandidates", () => {
  it("starts with fallbackSrc when there is no primary image", () => {
    expect(
      buildItemImageCandidates({
        src: null,
        fallbackSrc: "fallback",
        alt: "Serration",
        deFallbacks: EMPTY_DE,
        wikiFallbacks: EMPTY_WIKI,
      }),
    ).toEqual(["fallback"]);
  });

  it("keeps primary and Forma sources ahead of fallbackSrc", () => {
    const formaUrl = itemImageFirstSource(null, "Aura Forma");
    expect(formaUrl).toBeTruthy();

    expect(
      buildItemImageCandidates({
        src: "primary",
        fallbackSrc: "fallback",
        alt: "Serration",
        deFallbacks: EMPTY_DE,
        wikiFallbacks: EMPTY_WIKI,
      }),
    ).toEqual(["primary", "fallback"]);

    expect(
      buildItemImageCandidates({
        src: null,
        fallbackSrc: "fallback",
        alt: "Aura Forma",
        deFallbacks: EMPTY_DE,
        wikiFallbacks: EMPTY_WIKI,
      }),
    ).toEqual([formaUrl, "fallback"]);
  });

  it("deduplicates when fallbackSrc equals src", () => {
    expect(
      buildItemImageCandidates({
        src: "primary",
        fallbackSrc: "primary",
        alt: "Serration",
        deFallbacks: EMPTY_DE,
        wikiFallbacks: EMPTY_WIKI,
      }),
    ).toEqual(["primary"]);
  });

  it("appends late-arriving Wiki and DE fallbacks after fallbackSrc", () => {
    const initial = buildItemImageCandidates({
      src: "primary",
      fallbackSrc: "fallback",
      alt: "Serration",
      deFallbacks: EMPTY_DE,
      wikiFallbacks: EMPTY_WIKI,
    });
    const updated = buildItemImageCandidates({
      src: "primary",
      fallbackSrc: "fallback",
      alt: "Serration",
      deFallbacks: new Map([["fallback", "de-cdn"]]),
      wikiFallbacks: {
        byUrl: new Map([["fallback", "wiki-url"]]),
        byName: new Map([["serration", "wiki-url"]]),
      },
    });
    expect(initial).toEqual(["primary", "fallback"]);
    expect(updated).toEqual(["primary", "fallback", "wiki-url", "de-cdn"]);
    expect(updated.length).toBeGreaterThan(initial.length);
  });

  it("returns an empty list when no primary, Forma, DE, or Wiki URL exists", () => {
    expect(
      buildItemImageCandidates({
        src: null,
        fallbackSrc: null,
        alt: "Serration",
        deFallbacks: EMPTY_DE,
        wikiFallbacks: EMPTY_WIKI,
      }),
    ).toEqual([]);
  });
});
