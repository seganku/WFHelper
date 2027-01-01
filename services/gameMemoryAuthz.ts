// Proton often keeps fewer than Sainan's three copies, so accept a unique leading match.
import fs from "node:fs";

import { withScope } from "./logger";
import { createScanPacer } from "./scanPace";

const log = withScope("gameMemory");

const ACCOUNT_ID_MARKERS = [Buffer.from("?accountId="), Buffer.from("&accountId=")] as const;
// Since build 2026.12.08.23.26 the query above only lives in the buffer of a request in
// flight, so it is usually gone by the time we scan. login.php's response stays for the
// session: {..."Nonce":<n>,"BuildLabel":"...",..."id":"<accountId>",...}, and its Nonce
// is the one the game sends. The id was 752 bytes after the Nonce in that build.
const LOGIN_NONCE_MARKER = Buffer.from('"Nonce":');
const LOGIN_NONCE_TAIL = Buffer.from(',"BuildLabel":"');
const LOGIN_ID_KEY = Buffer.from('"id":"');
const LOGIN_ID_WINDOW = 8 * 1024;
// "Nonce": is a common JSON key; cap how many we go back and read per process.
const MAX_LOGIN_ANCHORS = 64;
const CHUNK = 16 * 1024 * 1024;
// An auth string is <70 bytes; overlap chunks so a match can't split across them.
const OVERLAP = 256;
const ACCOUNT_ID_LEN = 24; // DE account ids are 24-hex Mongo ObjectIds
const NONCE_SEP = "&nonce=";
const MAX_NONCE_DIGITS = 24;
// start-end perms offset dev inode [pathname]
const MAPS_LINE = /^([0-9a-f]+)-([0-9a-f]+) (\S{4}) \S+ \S+ +\S+(?:\s+(.*))?$/;
const MAX_REGION_BYTES = 4 * 1024 * 1024 * 1024; // reserve guard, never a real heap

interface AuthzScanDiagnostics {
  truncated: number;
  invalidAccountId: number;
  missingNonce: number;
  emptyNonce: number;
  nonceTooLong: number;
  /** A "Nonce": key that is not login.php's response. */
  notLoginResponse: number;
  /** A login response with no account id near its Nonce. */
  missingLoginId: number;
}

type AuthzParseResult =
  | { authz: string; rejection: null }
  | { authz: null; rejection: keyof AuthzScanDiagnostics };

export function createAuthzScanDiagnostics(): AuthzScanDiagnostics {
  return {
    truncated: 0,
    invalidAccountId: 0,
    missingNonce: 0,
    emptyNonce: 0,
    nonceTooLong: 0,
    notLoginResponse: 0,
    missingLoginId: 0,
  };
}

function parseAuthzCandidate(view: Buffer, at: number, markerLength: number): AuthzParseResult {
  const idStart = at + markerLength;
  const idEnd = idStart + ACCOUNT_ID_LEN;
  if (idEnd > view.length) return { authz: null, rejection: "truncated" };
  const accountId = view.toString("latin1", idStart, idEnd);
  if (!/^[0-9a-f]{24}$/i.test(accountId)) {
    return { authz: null, rejection: "invalidAccountId" };
  }
  if (idEnd + NONCE_SEP.length > view.length) {
    return { authz: null, rejection: "truncated" };
  }
  if (view.toString("latin1", idEnd, idEnd + NONCE_SEP.length) !== NONCE_SEP) {
    return { authz: null, rejection: "missingNonce" };
  }
  const nonce = readNonce(view, idEnd + NONCE_SEP.length);
  if (nonce.rejection) return { authz: null, rejection: nonce.rejection };
  return { authz: `?accountId=${accountId.toLowerCase()}&nonce=${nonce.digits}`, rejection: null };
}

function isDigit(c: number | undefined): boolean {
  return c !== undefined && c >= 0x30 && c <= 0x39;
}

function readNonce(
  view: Buffer,
  start: number,
): { digits: string; end: number; rejection: keyof AuthzScanDiagnostics | null } {
  let p = start;
  while (p < view.length && p - start < MAX_NONCE_DIGITS && isDigit(view[p])) p++;
  const digits = view.toString("latin1", start, p);
  if (digits.length === 0) {
    return { digits, end: p, rejection: p === view.length ? "truncated" : "emptyNonce" };
  }
  if (isDigit(view[p])) return { digits, end: p, rejection: "nonceTooLong" };
  return { digits, end: p, rejection: null };
}

/** The 24-hex value of `"id":"<id>"` at `at`, or null. */
function loginIdAt(view: Buffer, at: number): string | null {
  const idStart = at + LOGIN_ID_KEY.length;
  if (idStart + ACCOUNT_ID_LEN + 1 > view.length) return null;
  if (view[idStart + ACCOUNT_ID_LEN] !== 0x22) return null; // closing quote
  const id = view.toString("latin1", idStart, idStart + ACCOUNT_ID_LEN);
  return /^[0-9a-f]{24}$/i.test(id) ? id.toLowerCase() : null;
}

/** The account id of the login response around a Nonce at [from, to): the nearest
 *  `"id":"<24 hex>"` after it, else before it, with no NUL in between so it is the
 *  same JSON text. */
function findLoginAccountId(view: Buffer, from: number, to: number): string | null {
  const ahead = view.subarray(0, Math.min(view.length, to + LOGIN_ID_WINDOW));
  for (let i = ahead.indexOf(LOGIN_ID_KEY, to); i !== -1; i = ahead.indexOf(LOGIN_ID_KEY, i + 1)) {
    if (view.subarray(to, i).includes(0)) break;
    const id = loginIdAt(view, i);
    if (id) return id;
  }
  const floor = Math.max(0, from - LOGIN_ID_WINDOW);
  for (let i = view.lastIndexOf(LOGIN_ID_KEY, from - 1); i >= floor; ) {
    if (view.subarray(i, from).includes(0)) break;
    const id = loginIdAt(view, i);
    if (id) return id;
    if (i === 0) break;
    i = view.lastIndexOf(LOGIN_ID_KEY, i - 1);
  }
  return null;
}

/** Parse login.php's response at a `"Nonce":` key into the auth query, or null. */
export function parseLoginResponseAt(
  view: Buffer,
  at: number,
  diagnostics?: AuthzScanDiagnostics,
): string | null {
  if (!view.subarray(at, at + LOGIN_NONCE_MARKER.length).equals(LOGIN_NONCE_MARKER)) return null;
  const nonce = readNonce(view, at + LOGIN_NONCE_MARKER.length);
  if (nonce.rejection) {
    // Other JSON uses "Nonce" too (Discord RPC sends "nonce":null and "nonce":"17").
    return tally({ authz: null, rejection: "notLoginResponse" }, diagnostics);
  }
  const tail = view.subarray(nonce.end, nonce.end + LOGIN_NONCE_TAIL.length);
  if (!tail.equals(LOGIN_NONCE_TAIL)) {
    const rejection = tail.length < LOGIN_NONCE_TAIL.length ? "truncated" : "notLoginResponse";
    return tally({ authz: null, rejection }, diagnostics);
  }
  const accountId = findLoginAccountId(view, at, nonce.end);
  if (!accountId) return tally({ authz: null, rejection: "missingLoginId" }, diagnostics);
  return `?accountId=${accountId}&nonce=${nonce.digits}`;
}

function tally(
  result: AuthzParseResult,
  diagnostics: AuthzScanDiagnostics | undefined,
): string | null {
  if (result.rejection && diagnostics) diagnostics[result.rejection] += 1;
  return result.authz;
}

/** Parse the auth string at a marker hit, or null when the offset is not one. */
export function parseAuthzAt(
  view: Buffer,
  at: number,
  diagnostics?: AuthzScanDiagnostics,
): string | null {
  const marker = ACCOUNT_ID_MARKERS.find((candidate) =>
    view.subarray(at, at + candidate.length).equals(candidate),
  );
  if (!marker) return null;
  return tally(parseAuthzCandidate(view, at, marker.length), diagnostics);
}

/** `seen` holds the absolute addresses already counted, so a match in the overlap
 *  of two chunks counts once; `address` is where view[0] sits in the game. */
export function scanBufferForAuthz(
  view: Buffer,
  counts: Map<string, number>,
  diagnostics?: AuthzScanDiagnostics,
  dedupe?: { address: number; seen: Set<number> },
): number {
  let markerHits = 0;
  for (const marker of ACCOUNT_ID_MARKERS) {
    let idx = 0;
    while ((idx = view.indexOf(marker, idx)) !== -1) {
      const at = idx;
      idx += marker.length;
      if (dedupe?.seen.has(dedupe.address + at)) continue;
      // parseAuthzAt re-derives the marker; the loop already knows it, and this
      // runs once per hit across every readable page of a multi-GB process.
      const parsed = parseAuthzCandidate(view, at, marker.length);
      if (dedupe) {
        // The authz is as long as the raw match, so reaching the view's end means the
        // nonce may be cut; the next chunk's overlap holds it whole, so read it there.
        const cut =
          parsed.rejection === "truncated" ||
          (parsed.authz !== null && at + parsed.authz.length >= view.length);
        if (cut) continue;
        dedupe.seen.add(dedupe.address + at);
      }
      markerHits += 1;
      const authz = tally(parsed, diagnostics);
      if (authz !== null) counts.set(authz, (counts.get(authz) ?? 0) + 1);
    }
  }
  return markerHits;
}

interface AuthzScanSummary {
  counts: Map<string, number>;
  /** Query-string markers (`?accountId=` / `&accountId=`) seen. */
  markerHits: number;
  /** `"Nonce":` keys seen, login response or not. */
  loginAnchors: number;
  diagnostics: AuthzScanDiagnostics;
}

interface AuthzCollector extends MemoryScanVisitor {
  result(): AuthzScanSummary;
}

/** Counts auth candidates from both the request query and login.php's response.
 *  The response's id can sit outside the chunk that holds its Nonce, so those are
 *  read again around the anchor once the walk of a process is done. */
export function createAuthzCollector(): AuthzCollector {
  const counts = new Map<string, number>();
  const diagnostics = createAuthzScanDiagnostics();
  let markerHits = 0;
  let loginAnchors = 0;
  let seen = new Set<number>();
  let anchors: Array<{ address: number; region: ScannableRegion }> = [];

  return {
    chunk(view, address, region) {
      markerHits += scanBufferForAuthz(view, counts, diagnostics, { address, seen });
      let idx = 0;
      while ((idx = view.indexOf(LOGIN_NONCE_MARKER, idx)) !== -1) {
        const at = address + idx;
        idx += LOGIN_NONCE_MARKER.length;
        if (seen.has(at)) continue;
        seen.add(at);
        loginAnchors += 1;
        if (anchors.length < MAX_LOGIN_ANCHORS) anchors.push({ address: at, region });
      }
    },
    wantsWiderScan() {
      return counts.size === 0 && anchors.length === 0;
    },
    async finish(reader) {
      for (const anchor of anchors) {
        const span = reader.readableSpan?.(anchor.address, LOGIN_ID_WINDOW) ?? anchor.region;
        const low = Math.max(span.start, anchor.address - LOGIN_ID_WINDOW);
        const high = Math.min(span.end, anchor.address + LOGIN_ID_WINDOW);
        if (high <= anchor.address) continue;
        const buf = Buffer.alloc(high - low);
        const n = await reader.read(low, buf);
        const authz = parseLoginResponseAt(buf.subarray(0, n), anchor.address - low, diagnostics);
        if (authz !== null) counts.set(authz, (counts.get(authz) ?? 0) + 1);
      }
      // Addresses only mean something within one process.
      anchors = [];
      seen = new Set();
    },
    result() {
      return { counts, markerHits, loginAnchors, diagnostics };
    },
  };
}

// Pick a unique most-frequent match; equal leaders are not safe to use.
export function bestAuthz(counts: Map<string, number>): {
  authz: string | null;
  hits: number;
  ambiguous: boolean;
} {
  let authz: string | null = null;
  let hits = 0;
  let ambiguous = false;
  for (const [k, v] of counts) {
    if (v > hits) {
      authz = k;
      hits = v;
      ambiguous = false;
    } else if (v === hits && v > 0) {
      ambiguous = true;
    }
  }
  return { authz: ambiguous ? null : authz, hits, ambiguous };
}

export interface ScannableRegion {
  start: number;
  end: number;
}

export interface ProcessMemoryReader {
  read(address: number, out: Buffer): Promise<number>;
  readableSpan?(address: number, limit: number): ScannableRegion | null;
}

export function spanAround(
  ascending: Iterable<ScannableRegion>,
  address: number,
  limit: number,
): ScannableRegion | null {
  let run: ScannableRegion | null = null;
  for (const region of ascending) {
    if (run !== null && region.start === run.end) {
      run.end = region.end;
    } else {
      if (run !== null && run.end > address) break;
      if (region.start > address) return null;
      run = { start: region.start, end: region.end };
    }
    if (run.end >= address + limit) break;
  }
  if (run === null || address < run.start || address >= run.end) return null;
  return { start: Math.max(run.start, address - limit), end: Math.min(run.end, address + limit) };
}

/** One consumer of a game-memory walk. Chunks of a region overlap by OVERLAP bytes. */
export interface MemoryScanVisitor {
  chunk(view: Buffer, address: number, region: ScannableRegion): void;
  /** Runs once per scanned process before its handle closes. */
  finish?(reader: ProcessMemoryReader): Promise<void>;
  /** Linux only: rescan private file-backed mappings after an empty anonymous pass. */
  wantsWiderScan?(): boolean;
}

interface LinuxMemoryScan {
  /** "process-not-found" or "mem-open-<code>"; null once the scan ran. */
  failure: string | null;
  regions: number;
  bytes: number;
}

// The auth string is built at runtime, so it only ever lives in private writable
// memory. Reading /dev/ or special mappings faults the driver and stalls the game.
export function scannableRegionFromMapsLine(line: string, widen = false): ScannableRegion | null {
  const m = line.match(MAPS_LINE);
  if (!m) return null;
  const perms = m[3];
  if (perms[0] !== "r" || perms[1] !== "w" || perms[3] !== "p") return null;
  const path = (m[4] ?? "").trim();
  if (path.startsWith("/dev/")) return null;
  if (path.startsWith("[vvar") || path === "[vdso]" || path === "[vsyscall]") return null;
  if (!widen && path !== "") return null;
  const start = parseInt(m[1], 16);
  const end = parseInt(m[2], 16);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start) return null;
  if (end - start > MAX_REGION_BYTES) return null;
  return { start, end };
}

function* scannableRegions(lines: string[], widen: boolean): Generator<ScannableRegion> {
  for (const line of lines) {
    const region = scannableRegionFromMapsLine(line, widen);
    if (region) yield region;
  }
}

// comm is capped at 15 chars, so Warframe.x64.exe reads "Warframe.x64.ex". Matching
// on "warframe" alone once picked a script whose comm was "warframe-unfocu".
export function isWarframeComm(comm: string): boolean {
  return comm.trim().toLowerCase().startsWith("warframe.x64");
}

function findWarframePid(): number | null {
  let entries: string[];
  try {
    entries = fs.readdirSync("/proc");
  } catch {
    return null;
  }
  let best: number | null = null;
  let bestPages = 0;
  for (const e of entries) {
    if (!/^\d+$/.test(e)) continue;
    try {
      if (!isWarframeComm(fs.readFileSync(`/proc/${e}/comm`, "utf8"))) continue;
      // A zombie Warframe.x64.ex stays in /proc beside the live game with 0 resident
      // pages. Taking the largest set also avoids the launcher's -applet: copy.
      const pages = Number(fs.readFileSync(`/proc/${e}/statm`, "utf8").split(" ")[1]) || 0;
      if (pages > bestPages) {
        best = Number(e);
        bestPages = pages;
      }
    } catch {
      // process exited between readdir and read
    }
  }
  return best;
}

interface AuthzResult {
  authz: string | null;
  // "ok-Nx", "process-not-found", "mem-open-EACCES", "crumbs-not-found"
  reason: string;
}

/** Walks the game's private writable memory through /proc/<pid>/mem, read-only.
 *  A scan rests between reads per the PC performance profile unless paced is false. */
export async function scanGameMemoryLinux(
  visitor: MemoryScanVisitor,
  { paced = true }: { paced?: boolean } = {},
): Promise<LinuxMemoryScan> {
  const pid = findWarframePid();
  if (!pid) return { failure: "process-not-found", regions: 0, bytes: 0 };

  let fh: fs.promises.FileHandle;
  try {
    fh = await fs.promises.open(`/proc/${pid}/mem`, "r");
  } catch (e) {
    return {
      failure: `mem-open-${(e as NodeJS.ErrnoException).code}`,
      regions: 0,
      bytes: 0,
    };
  }

  const buf = Buffer.allocUnsafe(CHUNK);
  let chunkNo = 0;
  const pacer = paced ? createScanPacer() : null;
  let regions = 0;
  let bytes = 0;
  let maps: string[] = [];
  let widened = false;

  const scanPass = async (lines: string[], widen: boolean) => {
    for (const region of scannableRegions(lines, widen)) {
      regions += 1;
      for (let addr = region.start; addr < region.end; addr += CHUNK - OVERLAP) {
        const len = Math.min(CHUNK, region.end - addr);
        let n: number;
        try {
          ({ bytesRead: n } = await fh.read(buf, 0, len, addr));
        } catch {
          continue; // uncommitted / guard page
        }
        if (!n) continue;
        bytes += n;
        visitor.chunk(buf.subarray(0, n), addr, region);
        if (++chunkNo % 8 === 0) await new Promise((r) => setImmediate(r));
        await pacer?.rest();
      }
    }
  };

  const reader: ProcessMemoryReader = {
    async read(address, out) {
      try {
        return (await fh.read(out, 0, out.length, address)).bytesRead;
      } catch {
        return 0;
      }
    },
    readableSpan(address, limit) {
      return spanAround(scannableRegions(maps, widened), address, limit);
    },
  };

  try {
    maps = (await fs.promises.readFile(`/proc/${pid}/maps`, "utf8")).split("\n");
    await scanPass(maps, false);
    if (visitor.wantsWiderScan?.()) {
      log.info("No match in anonymous memory - widening to private file-backed regions");
      widened = true;
      await scanPass(maps, true);
    }
    await visitor.finish?.(reader);
  } finally {
    await fh.close();
  }
  return { failure: null, regions, bytes };
}

// Scan the running game's memory and return its ?accountId=...&nonce=... query.
// Async + chunked so the ~GBs of committed memory never block the main thread.
export async function readGameAuthz(): Promise<AuthzResult> {
  const collector = createAuthzCollector();
  const scan = await scanGameMemoryLinux(collector);
  if (scan.failure) return { authz: null, reason: scan.failure };

  const { counts, markerHits, loginAnchors, diagnostics } = collector.result();
  const scanned = `${scan.regions} regions, ${Math.round(scan.bytes / (1024 * 1024))} MB`;
  if (counts.size === 0) {
    // Same breakdown the Windows scan reports: markers with no usable string
    // means the shape changed, no markers at all means we looked in the wrong place.
    log.warn(
      `No auth crumbs found: markers=${markerHits}, loginAnchors=${loginAnchors}, ` +
        `scanned=${scanned}, rejects=${JSON.stringify(diagnostics)}`,
    );
    return { authz: null, reason: "crumbs-not-found" };
  }
  const { authz, hits, ambiguous } = bestAuthz(counts);
  if (ambiguous) {
    log.warn(`Multiple auth matches share the highest frequency (${hits}) - refusing all`);
    return { authz: null, reason: "crumbs-ambiguous" };
  }
  if (counts.size > 1)
    log.warn(`Multiple distinct auth matches (${counts.size}) - using the most frequent`);
  log.info(`Auth match found ${hits}x (scanned ${scanned})`);
  return { authz, reason: `ok-${hits}x` };
}
