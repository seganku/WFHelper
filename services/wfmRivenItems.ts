import { createJsonCache } from "./jsonCache";
import { withScope } from "./logger";
import { getRivenFamilySlug } from "./rivenData";
import * as wfmClient from "./wfmClient";

const log = withScope("wfmRivenItems");

const CACHE_FILE = "wfm-riven-items.json";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
// v1 /riven/items answers 404 since the 2026 API cut; v2 lists the same
// weapons under `data[].slug` with names nested per language.
const RIVEN_WEAPONS_PATH = "/riven/weapons";

interface CachePayload {
  fetchedAt: number;
  /** slug -> English name. */
  items: Record<string, string>;
}

interface RivenWeapons {
  fetchedAt: number;
  slugs: ReadonlySet<string>;
  names: Readonly<Record<string, string>>;
}

let _memo: RivenWeapons | null = null;
let _inFlight: Promise<RivenWeapons | null> | null = null;
let _loggedFailure = false;
// The disk cache held nothing usable; the sync name lookup stops re-reading it
// per call until a memoize() proves a list exists.
let _diskCacheMissed = false;

// An entry-less payload is treated as no cache at all: the list is only useful
// as a closed set, and an empty one would reject every weapon.
const cache = createJsonCache<CachePayload>(CACHE_FILE, (raw) => {
  if (!raw || typeof raw !== "object") return null;
  const parsed = raw as Partial<CachePayload>;
  if (typeof parsed.fetchedAt !== "number" || !Number.isFinite(parsed.fetchedAt)) return null;
  if (!parsed.items || typeof parsed.items !== "object" || Array.isArray(parsed.items)) return null;
  const items: Record<string, string> = {};
  for (const [slug, name] of Object.entries(parsed.items)) {
    if (slug && typeof name === "string") items[slug] = name;
  }
  return Object.keys(items).length > 0 ? { fetchedAt: parsed.fetchedAt, items } : null;
});

function logFailureOnce(message: string, err?: unknown): void {
  if (_loggedFailure) return;
  _loggedFailure = true;
  if (err === undefined) log.warn(message);
  else log.warn(message, err);
}

function englishName(entry: Record<string, unknown>): string | null {
  const i18n = entry.i18n;
  if (!i18n || typeof i18n !== "object") return null;
  const en = (i18n as Record<string, unknown>).en;
  if (!en || typeof en !== "object") return null;
  const name = (en as Record<string, unknown>).name;
  return typeof name === "string" && name ? name : null;
}

function parseItems(raw: unknown): Record<string, string> | null {
  const list = raw && typeof raw === "object" ? (raw as { data?: unknown }).data : null;
  if (!Array.isArray(list)) return null;
  const items: Record<string, string> = {};
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const slug = record.slug;
    if (typeof slug !== "string" || !slug) continue;
    items[slug] = englishName(record) ?? slug;
  }
  return Object.keys(items).length > 0 ? items : null;
}

function memoize(fetchedAt: number, items: Record<string, string>): RivenWeapons {
  _diskCacheMissed = false;
  _memo = { fetchedAt, slugs: new Set(Object.keys(items)), names: items };
  return _memo;
}

async function refresh(): Promise<RivenWeapons | null> {
  let items: Record<string, string> | null;
  try {
    items = parseItems(
      await wfmClient.requestV2("GET", RIVEN_WEAPONS_PATH, { priority: "background" }),
    );
  } catch (err) {
    logFailureOnce(`Failed to fetch ${RIVEN_WEAPONS_PATH}`, err);
    return null;
  }
  if (!items) {
    logFailureOnce(`Unusable ${RIVEN_WEAPONS_PATH} payload`);
    return null;
  }
  const fetchedAt = Date.now();
  const weapons = memoize(fetchedAt, items);
  cache.write({ fetchedAt, items });
  _loggedFailure = false;
  return weapons;
}

async function load(): Promise<RivenWeapons | null> {
  const now = Date.now();
  if (_memo && now - _memo.fetchedAt < CACHE_TTL_MS) return _memo;
  if (!_memo) {
    const cached = cache.read();
    if (cached && now - cached.fetchedAt < CACHE_TTL_MS) {
      return memoize(cached.fetchedAt, cached.items);
    }
  }
  if (_inFlight) return _inFlight;
  _inFlight = refresh().finally(() => {
    _inFlight = null;
  });
  return _inFlight;
}

// A failed refresh returns null; a stale set would reject a newly listed weapon.
export async function getRivenWeaponSlugs(): Promise<ReadonlySet<string> | null> {
  return (await load())?.slugs ?? null;
}

function cachedNames(): Readonly<Record<string, string>> | null {
  if (!_memo && !_diskCacheMissed) {
    const cached = cache.read();
    if (cached) memoize(cached.fetchedAt, cached.items);
    else _diskCacheMissed = true;
  }
  return _memo?.names ?? null;
}

/** Returns the cached English weapon name for a WFM riven slug, if cached. */
export function getCachedRivenWeaponName(slug: string): string | null {
  return cachedNames()?.[slug] ?? null;
}

/** The slug WFM keys this weapon's riven auctions by. It is the family slug,
 *  except where the cached list has the weapon under another one, such as
 *  Dark Split-Sword under "dark_split_sword_(dual_swords)". */
export function resolveRivenMarketSlug(weaponName: string): string {
  const family = getRivenFamilySlug(weaponName);
  const names = cachedNames();
  if (!names || names[family]) return family;
  const wanted = weaponName.trim().toLowerCase();
  const listed = Object.entries(names).find(([, name]) => name.toLowerCase() === wanted);
  return listed?.[0] ?? family;
}

/** null means the list is unavailable, so callers must fail open rather than
 *  read it as "not a riven weapon". */
export async function isRivenWeaponSlug(slug: string): Promise<boolean | null> {
  const slugs = await getRivenWeaponSlugs();
  return slugs ? slugs.has(slug) : null;
}

export function resetRivenItemsForTest(): void {
  _memo = null;
  _inFlight = null;
  _loggedFailure = false;
  _diskCacheMissed = false;
}
