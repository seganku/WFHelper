import { FORMA_ICON_URL } from "../assetUrls.js";
import type { WikiImageFallbacks } from "../deImageFallback.js";
import type { InventoryViewItem } from "../inventoryMarket.js";
import { itemLabel } from "../itemLabel.js";

type CardImageItem = Pick<
  InventoryViewItem,
  "displayImageUrl" | "imageUrl" | "name" | "displayName"
>;

interface CardImageProps {
  src: string | null;
  fallbackSrc: string | null;
  alt: string;
  auditKey: string;
}

/** The first source ItemImage tries before a caller or store fallback. */
export function itemImageFirstSource(src: string | null | undefined, alt: string): string | null {
  return src || (/\bforma\b/i.test(alt) ? FORMA_ICON_URL : null);
}

/**
 * Ordered, deduplicated URL candidates for ItemImage:
 * 1. primary source (`src` or Forma fallback)
 * 2. Forma fallback (when different from primary)
 * 3. caller-supplied `fallbackSrc`
 * 4. Warframe Wiki framed card fallback (by URL for `fallbackSrc`/`src`, then by English name)
 * 5. DE Public Export flat texture fallback (for `fallbackSrc` or `src`)
 */
export function buildItemImageCandidates(args: {
  src?: string | null;
  fallbackSrc?: string | null;
  alt: string;
  auditKey?: string | null;
  deFallbacks: ReadonlyMap<string, string>;
  wikiFallbacks: Pick<WikiImageFallbacks, "byUrl" | "byName">;
}): string[] {
  const { src = null, fallbackSrc = null, alt, auditKey = null, deFallbacks, wikiFallbacks } = args;
  const out: string[] = [];
  const push = (url: string | null | undefined): void => {
    if (url && !out.includes(url)) out.push(url);
  };

  push(itemImageFirstSource(src, alt));
  push(itemImageFirstSource(null, alt));
  push(fallbackSrc);
  if (fallbackSrc) push(wikiFallbacks.byUrl.get(fallbackSrc));
  if (src) push(wikiFallbacks.byUrl.get(src));

  const nameKey = (auditKey || alt).trim().toLowerCase();
  if (nameKey) push(wikiFallbacks.byName.get(nameKey));

  if (fallbackSrc) push(deFallbacks.get(fallbackSrc));
  if (src) push(deFallbacks.get(src));

  return out;
}

/** ItemImage props for an inventory card or list row. The missing-icon filter
 *  reads the same props, so it cannot drift from what the card draws. */
export function inventoryCardImage(item: CardImageItem): CardImageProps {
  return {
    src: item.displayImageUrl,
    fallbackSrc: item.imageUrl !== item.displayImageUrl ? item.imageUrl : null,
    alt: itemLabel(item),
    auditKey: item.name,
  };
}

/** True when the card has neither a first source nor a fallback source, or
 *  shows a runtime placeholder recorded in placeholderNames by auditKey. */
export function inventoryCardShowsPlaceholder(
  item: CardImageItem,
  placeholderNames: ReadonlySet<string>,
): boolean {
  const image = inventoryCardImage(item);
  return (
    (itemImageFirstSource(image.src, image.alt) === null && !image.fallbackSrc) ||
    placeholderNames.has(image.auditKey)
  );
}
