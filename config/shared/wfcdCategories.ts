/** Categories, limits and allowed fields for WFCD updates. */
import { asRecord } from "./objectValidation";

// Order matches the categories the app loads; the feed adds Components for component refs.
export const WFCD_ITEM_CATEGORIES = [
  "Warframes",
  "Primary",
  "Secondary",
  "Melee",
  "Sentinels",
  "Pets",
  "Archwing",
  "Arch-Gun",
  "Arch-Melee",
  "Mods",
  "Resources",
  "Misc",
  "Relics",
  "Fish",
  "Gear",
  "Arcanes",
] as const;

export const WFCD_FEED_CATEGORIES = [...WFCD_ITEM_CATEGORIES, "Components"] as const;

export type WfcdFeedCategory = (typeof WFCD_FEED_CATEGORIES)[number];

export function isWfcdFeedCategory(value: unknown): value is WfcdFeedCategory {
  return WFCD_FEED_CATEGORIES.some((category) => category === value);
}

export const WFCD_FEED_MAX_STRING = 8192;

// @wfcd/items 1.1276.6 row counts; min = ceil(0.7 * count), max = 4 * count + 50.
export const WFCD_FEED_ROW_LIMITS: Record<WfcdFeedCategory, { min: number; max: number }> = {
  Warframes: { min: 87, max: 542 },
  Primary: { min: 138, max: 838 },
  Secondary: { min: 105, max: 646 },
  Melee: { min: 189, max: 1126 },
  Sentinels: { min: 12, max: 118 },
  Pets: { min: 47, max: 314 },
  Archwing: { min: 4, max: 70 },
  "Arch-Gun": { min: 14, max: 130 },
  "Arch-Melee": { min: 7, max: 86 },
  Mods: { min: 1267, max: 7286 },
  Resources: { min: 170, max: 1018 },
  Misc: { min: 885, max: 5102 },
  Relics: { min: 2243, max: 12866 },
  Fish: { min: 89, max: 554 },
  Gear: { min: 129, max: 786 },
  Arcanes: { min: 121, max: 738 },
  Components: { min: 1558, max: 8950 },
};

/**
 * Version of the WFCD_ROW_FIELDS projection. Bump it whenever a field is added or removed:
 * cached feed files trimmed with an older projection are then downloaded and trimmed again.
 */
export const WFCD_PROJECTION_VERSION = 3;

/** `true` keeps a primitive or an array of primitives; `[spec]` an array of objects; `spec` an object. */
type FieldSpec = { readonly [key: string]: true | FieldSpec | readonly [FieldSpec] };

const DROP_FIELDS = { location: true, type: true, chance: true, rarity: true } as const;

export const WFCD_ROW_FIELDS: FieldSpec = {
  uniqueName: true,
  name: true,
  category: true,
  type: true,
  productCategory: true,
  description: true,
  imageName: true,
  wikiaThumbnail: true,
  wikiaUrl: true,
  masteryReq: true,
  masterable: true,
  tradable: true,
  vaulted: true,
  exalted: true,
  tags: true,
  ducats: true,
  drops: [DROP_FIELDS],
  // Mods: the Inventory mod collection filters read these.
  rarity: true,
  polarity: true,
  modSet: true,
  compatName: true,
  isAugment: true,
  fusionLimit: true,
  excludeFromCodex: true,
  levelStats: [{ stats: true }],
  components: [
    {
      uniqueName: true,
      name: true,
      imageName: true,
      itemCount: true,
      tradable: true,
      ducats: true,
      drops: [DROP_FIELDS],
    },
  ],
  rewards: [
    {
      chance: true,
      rarity: true,
      item: {
        uniqueName: true,
        name: true,
        imageName: true,
        ducats: true,
        warframeMarket: { id: true, urlName: true, url_name: true },
      },
    },
  ],
};

type Primitive = string | number | boolean | null;

function isPrimitive(value: unknown): value is Primitive {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function project(source: Record<string, unknown>, spec: FieldSpec, state: { long: boolean }) {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(spec)) {
    const value = source[key];
    if (value === undefined) continue;
    const rule = spec[key];
    let kept: unknown;
    if (rule === true) {
      const list = Array.isArray(value) ? (value as unknown[]) : [value];
      if (list.every(isPrimitive)) kept = value;
    } else if (Array.isArray(rule)) {
      if (Array.isArray(value)) {
        kept = value.flatMap((entry) => {
          const record = asRecord(entry);
          return record ? [project(record, rule[0], state)] : [];
        });
      }
    } else {
      const record = asRecord(value);
      if (record) kept = project(record, rule as FieldSpec, state);
    }
    if (kept === undefined) continue;
    for (const text of Array.isArray(kept) ? kept : [kept]) {
      if (typeof text === "string" && text.length > WFCD_FEED_MAX_STRING) state.long = true;
    }
    out[key] = kept;
  }
  return out;
}

export function isUsableWfcdRow(
  row: unknown,
): row is Record<string, unknown> & { uniqueName: string; name: string } {
  const record = asRecord(row);
  return (
    typeof record?.uniqueName === "string" &&
    record.uniqueName.length > 0 &&
    record.uniqueName.length <= 256 &&
    typeof record.name === "string"
  );
}

/** The allowlisted fields of one row, or null for an unusable row or an overlong kept string. */
export function trimWfcdRow(row: unknown): Record<string, unknown> | null {
  if (!isUsableWfcdRow(row)) return null;
  const state = { long: false };
  const trimmed = project(row, WFCD_ROW_FIELDS, state);
  return state.long ? null : trimmed;
}

/** Trimmed rows of one category, or null when the input is not an array or the kept count is out of range. */
export function trimWfcdCategory(
  category: WfcdFeedCategory,
  rows: unknown,
): { rows: Record<string, unknown>[]; dropped: number } | null {
  if (!Array.isArray(rows)) return null;
  const kept: Record<string, unknown>[] = [];
  for (const row of rows) {
    const trimmed = trimWfcdRow(row);
    if (trimmed) kept.push(trimmed);
  }
  const limits = WFCD_FEED_ROW_LIMITS[category];
  if (kept.length < limits.min || kept.length > limits.max) return null;
  return { rows: kept, dropped: rows.length - kept.length };
}
