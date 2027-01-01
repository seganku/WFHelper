import { describe, it, expect, vi } from "vitest";

import {
  bestAuthz,
  createAuthzCollector,
  createAuthzScanDiagnostics,
  isWarframeComm,
  parseAuthzAt,
  parseLoginResponseAt,
  scanBufferForAuthz,
  scannableRegionFromMapsLine,
} from "../../services/gameMemoryAuthz";

const ACC = "0123456789abcdef01234567"; // 24 hex
const VALID = `?accountId=${ACC}&nonce=1712345678901`;
const NEEDLE_AT = (buf: Buffer) => buf.indexOf("?accountId=");

describe("parseAuthzAt", () => {
  it("extracts a well-formed auth string", () => {
    const buf = Buffer.from(`noise\x00\x01${VALID}\x00tail`, "latin1");
    expect(parseAuthzAt(buf, NEEDLE_AT(buf))).toBe(VALID);
  });

  it("stops the nonce at the first non-digit", () => {
    const buf = Buffer.from(`?accountId=${ACC}&nonce=42&extra=x`, "latin1");
    expect(parseAuthzAt(buf, 0)).toBe(`?accountId=${ACC}&nonce=42`);
  });

  it("accepts accountId after another query parameter", () => {
    const buf = Buffer.from(`?platform=pc&accountId=${ACC}&nonce=42`, "latin1");
    expect(parseAuthzAt(buf, buf.indexOf("&accountId="))).toBe(`?accountId=${ACC}&nonce=42`);
  });

  it("normalizes uppercase account ids", () => {
    const uppercase = ACC.toUpperCase();
    const buf = Buffer.from(`?accountId=${uppercase}&nonce=42`, "latin1");
    expect(parseAuthzAt(buf, 0)).toBe(`?accountId=${ACC}&nonce=42`);
  });

  it("rejects a non-hex account id", () => {
    const buf = Buffer.from(`?accountId=zzz456789abcdef01234567&nonce=42`, "latin1");
    expect(parseAuthzAt(buf, 0)).toBeNull();
  });

  it("rejects a short account id", () => {
    const buf = Buffer.from(`?accountId=abc&nonce=42`, "latin1");
    expect(parseAuthzAt(buf, 0)).toBeNull();
  });

  it("rejects a missing &nonce= separator", () => {
    const buf = Buffer.from(`?accountId=${ACC}?nonce=42`, "latin1");
    expect(parseAuthzAt(buf, 0)).toBeNull();
  });

  it("rejects an empty nonce", () => {
    const buf = Buffer.from(`?accountId=${ACC}&nonce=x`, "latin1");
    expect(parseAuthzAt(buf, 0)).toBeNull();
  });

  it("accepts a nonce at the 24-digit limit", () => {
    const nonce = "123456789012345678901234";
    const buf = Buffer.from(`?accountId=${ACC}&nonce=${nonce}\x00`, "latin1");
    expect(parseAuthzAt(buf, 0)).toBe(`?accountId=${ACC}&nonce=${nonce}`);
  });

  it("rejects a nonce above the 24-digit limit", () => {
    const buf = Buffer.from(`?accountId=${ACC}&nonce=1234567890123456789012345\x00`, "latin1");
    expect(parseAuthzAt(buf, 0)).toBeNull();
  });

  it("returns null when the match runs off the buffer end", () => {
    const buf = Buffer.from(`?accountId=${ACC}&nonce=`, "latin1");
    expect(parseAuthzAt(buf, 0)).toBeNull();
  });
});

describe("scannableRegionFromMapsLine", () => {
  const ANON = "7f1e40000000-7f1e40021000 rw-p 00000000 00:00 0 ";
  const NVIDIA = "7f1e30000000-7f1e30010000 rw-p 00000000 00:06 1234    /dev/nvidia0";
  const RENDERD = "7f1e31000000-7f1e31010000 rw-p 00000000 00:06 1235    /dev/dri/renderD128";
  const MEMFD = "7f1e2c000000-7f1e2c400000 rw-p 00000000 00:01 99   /memfd:wine-shm (deleted)";

  it("accepts a private anonymous writable region", () => {
    expect(scannableRegionFromMapsLine(ANON)).toEqual({
      start: 0x7f1e40000000,
      end: 0x7f1e40021000,
    });
  });

  it("accepts an anonymous region with no trailing pathname column", () => {
    expect(scannableRegionFromMapsLine("1000-2000 rw-p 00000000 00:00 0")).toEqual({
      start: 0x1000,
      end: 0x2000,
    });
  });

  it("rejects GPU device mappings", () => {
    expect(scannableRegionFromMapsLine(NVIDIA)).toBeNull();
    expect(scannableRegionFromMapsLine(RENDERD)).toBeNull();
  });

  it("rejects file-backed executable mappings", () => {
    const line = "55a1b2c00000-55a1b2c21000 r-xp 00000000 08:02 12345    /usr/bin/wine64";
    expect(scannableRegionFromMapsLine(line)).toBeNull();
  });

  it("rejects kernel special regions", () => {
    expect(
      scannableRegionFromMapsLine("7ffd8b1f9000-7ffd8b1fd000 rw-p 00000000 00:00 0   [vvar]"),
    ).toBeNull();
    expect(
      scannableRegionFromMapsLine("7ffd8b1fd000-7ffd8b1ff000 rw-p 00000000 00:00 0   [vdso]"),
    ).toBeNull();
    expect(
      scannableRegionFromMapsLine(
        "ffffffffff600000-ffffffffff601000 rw-p 00000000 00:00 0   [vsyscall]",
      ),
    ).toBeNull();
  });

  it("rejects read-only and shared anonymous regions", () => {
    expect(scannableRegionFromMapsLine("1000-2000 r--p 00000000 00:00 0 ")).toBeNull();
    expect(scannableRegionFromMapsLine("1000-2000 rw-s 00000000 00:00 0 ")).toBeNull();
    expect(scannableRegionFromMapsLine("1000-2000 ---p 00000000 00:00 0 ")).toBeNull();
  });

  it("rejects implausibly large reserves and empty ranges", () => {
    expect(scannableRegionFromMapsLine("100000000-500000001000 rw-p 00000000 00:00 0 ")).toBeNull();
    expect(scannableRegionFromMapsLine("2000-2000 rw-p 00000000 00:00 0 ")).toBeNull();
  });

  it("rejects garbage lines", () => {
    expect(scannableRegionFromMapsLine("")).toBeNull();
    expect(scannableRegionFromMapsLine("not a maps line")).toBeNull();
  });

  it("widens to private file-backed regions in the fallback pass", () => {
    expect(scannableRegionFromMapsLine(MEMFD)).toBeNull();
    expect(scannableRegionFromMapsLine(MEMFD, true)).toEqual({
      start: 0x7f1e2c000000,
      end: 0x7f1e2c400000,
    });
    expect(scannableRegionFromMapsLine(ANON, true)).not.toBeNull();
  });

  it("still excludes devices and special regions in the fallback pass", () => {
    expect(scannableRegionFromMapsLine(NVIDIA, true)).toBeNull();
    expect(scannableRegionFromMapsLine(RENDERD, true)).toBeNull();
    expect(
      scannableRegionFromMapsLine("7ffd8b1f9000-7ffd8b1fd000 rw-p 00000000 00:00 0   [vvar]", true),
    ).toBeNull();
    expect(
      scannableRegionFromMapsLine(
        "55a1b2c00000-55a1b2c21000 r-xp 00000000 08:02 12345    /usr/bin/wine64",
        true,
      ),
    ).toBeNull();
  });
});

describe("scanBufferForAuthz + bestAuthz", () => {
  it("accepts one well-formed match", () => {
    expect(bestAuthz(new Map([[VALID, 1]]))).toEqual({
      authz: VALID,
      hits: 1,
      ambiguous: false,
    });
  });

  it("counts repeated matches and picks the most frequent", () => {
    const other = `?accountId=ffffffffffffffffffffffff&nonce=99`;
    const buf = Buffer.from(`${VALID} junk ${VALID} \x00 ${other} ${VALID}`, "latin1");
    const counts = new Map<string, number>();
    scanBufferForAuthz(buf, counts);
    expect(counts.get(VALID)).toBe(3);
    expect(counts.get(other)).toBe(1);
    expect(bestAuthz(counts)).toEqual({ authz: VALID, hits: 3, ambiguous: false });
  });

  it("ignores malformed candidates while counting valid ones", () => {
    const buf = Buffer.from(`?accountId=bad&nonce=1 ${VALID}`, "latin1");
    const counts = new Map<string, number>();
    expect(scanBufferForAuthz(buf, counts)).toBe(2);
    expect(counts.size).toBe(1);
    expect(counts.get(VALID)).toBe(1);
  });

  it("reports rejection reasons without candidate contents", () => {
    const invalidId = "z".repeat(24);
    const tooLong = "1".repeat(25);
    const buf = Buffer.from(
      [
        `?accountId=${invalidId}&nonce=1`,
        `?accountId=${ACC}?nonce=1`,
        `?accountId=${ACC}&nonce=x`,
        `?accountId=${ACC}&nonce=${tooLong}`,
        `?accountId=${ACC}&nonce=`,
      ].join(" "),
      "latin1",
    );
    const diagnostics = createAuthzScanDiagnostics();

    expect(scanBufferForAuthz(buf, new Map(), diagnostics)).toBe(5);
    expect(diagnostics).toEqual({
      truncated: 1,
      invalidAccountId: 1,
      missingNonce: 1,
      emptyNonce: 1,
      nonceTooLong: 1,
      notLoginResponse: 0,
      missingLoginId: 0,
    });
  });

  it("bestAuthz returns null on an empty tally", () => {
    expect(bestAuthz(new Map())).toEqual({ authz: null, hits: 0, ambiguous: false });
  });

  it("rejects distinct candidates tied for the highest count", () => {
    const other = `?accountId=ffffffffffffffffffffffff&nonce=99`;
    expect(
      bestAuthz(
        new Map([
          [VALID, 2],
          [other, 2],
        ]),
      ),
    ).toEqual({ authz: null, hits: 2, ambiguous: true });
  });

  it("accepts a unique leader after a lower-count tie", () => {
    const other = `?accountId=ffffffffffffffffffffffff&nonce=99`;
    const leader = `?accountId=aaaaaaaaaaaaaaaaaaaaaaaa&nonce=7`;
    expect(
      bestAuthz(
        new Map([
          [VALID, 2],
          [other, 2],
          [leader, 3],
        ]),
      ),
    ).toEqual({ authz: leader, hits: 3, ambiguous: false });
  });
});

// Shape of login.php's response as the 2026.12.08.23.26 client keeps it in memory.
const LOGIN_NONCE = "4294967296123456789";
function loginResponse(id = ACC, gap = 700): string {
  return (
    `{"Groups":[],"ReferCode":"AAAA-BBBB-CCCC","Nonce":${LOGIN_NONCE},` +
    `"BuildLabel":"2026.12.08.23.26/abc","CrossPlatformAllowed":true,"pad":"${"x".repeat(gap)}",` +
    `"HUB":"https://arbiter.warframe.com/api/","id":"${id}","TwitchAuthToken":"t"}`
  );
}
const LOGIN_AUTHZ = `?accountId=${ACC}&nonce=${LOGIN_NONCE}`;
const NONCE_AT = (buf: Buffer) => buf.indexOf('"Nonce":');

describe("parseLoginResponseAt", () => {
  it("builds the auth query from the login response's Nonce and id", () => {
    const buf = Buffer.from(`  ${loginResponse()} `, "latin1");
    expect(parseLoginResponseAt(buf, NONCE_AT(buf))).toBe(LOGIN_AUTHZ);
  });

  it("normalizes an uppercase account id", () => {
    const buf = Buffer.from(loginResponse(ACC.toUpperCase()), "latin1");
    expect(parseLoginResponseAt(buf, NONCE_AT(buf))).toBe(LOGIN_AUTHZ);
  });

  it("finds an id that comes before the Nonce", () => {
    const text = `{"id":"${ACC}","Nonce":${LOGIN_NONCE},"BuildLabel":"x"}`;
    const buf = Buffer.from(text, "latin1");
    expect(parseLoginResponseAt(buf, NONCE_AT(buf))).toBe(LOGIN_AUTHZ);
  });

  it("skips ids that are not 24 hex characters", () => {
    const text = `"Nonce":${LOGIN_NONCE},"BuildLabel":"x","a":{"id":"short"},"id":"${ACC}"}`;
    const buf = Buffer.from(text, "latin1");
    expect(parseLoginResponseAt(buf, 0)).toBe(LOGIN_AUTHZ);
  });

  it("refuses other JSON that has a Nonce key", () => {
    const diagnostics = createAuthzScanDiagnostics();
    for (const text of [
      `{"evt":"READY","nonce":null,"Nonce":null}`,
      `{"Nonce":"17","id":"${ACC}"}`,
      `{"Nonce":12,"Other":"x","id":"${ACC}"}`,
    ]) {
      const buf = Buffer.from(text, "latin1");
      expect(parseLoginResponseAt(buf, NONCE_AT(buf), diagnostics)).toBeNull();
    }
    expect(diagnostics.notLoginResponse).toBe(3);
  });

  it("does not take an id from across a NUL, which is other memory", () => {
    const diagnostics = createAuthzScanDiagnostics();
    const text = `{"Nonce":${LOGIN_NONCE},"BuildLabel":"x"}  "id":"${ACC}"`;
    const buf = Buffer.from(text, "latin1");
    expect(parseLoginResponseAt(buf, NONCE_AT(buf), diagnostics)).toBeNull();
    expect(diagnostics.missingLoginId).toBe(1);
  });

  it("does not take an id beyond the search window", () => {
    const buf = Buffer.from(loginResponse(ACC, 9000), "latin1");
    expect(parseLoginResponseAt(buf, NONCE_AT(buf))).toBeNull();
  });

  it("returns null at an offset that is not a Nonce key", () => {
    const buf = Buffer.from(loginResponse(), "latin1");
    expect(parseLoginResponseAt(buf, 0)).toBeNull();
  });
});

describe("createAuthzCollector", () => {
  /** Feeds `memory` (based at `base`) in chunks that overlap like the real walk does. */
  async function collect(memory: Buffer, base = 0x10000, chunk = 1024, overlap = 256) {
    const collector = createAuthzCollector();
    const region = { start: base, end: base + memory.length };
    for (let off = 0; off < memory.length; off += chunk - overlap) {
      const view = memory.subarray(off, Math.min(memory.length, off + chunk));
      collector.chunk(view, base + off, region);
      if (off + chunk >= memory.length) break;
    }
    await collector.finish!({
      async read(address, out) {
        return memory.copy(out, 0, address - base, address - base + out.length);
      },
    });
    return collector.result();
  }

  it("finds the login response when its id is in a later chunk than its Nonce", async () => {
    const memory = Buffer.alloc(4096);
    memory.write(loginResponse(), 900, "latin1");
    const { counts, loginAnchors } = await collect(memory);
    expect(loginAnchors).toBe(1);
    expect(bestAuthz(counts)).toEqual({ authz: LOGIN_AUTHZ, hits: 1, ambiguous: false });
  });

  it("counts a query in the overlap of two chunks once", async () => {
    const memory = Buffer.alloc(2048);
    memory.write(VALID, 1024 - 200, "latin1"); // inside both the first and second chunk
    const { counts, markerHits } = await collect(memory);
    expect(markerHits).toBe(1);
    expect(counts.get(VALID)).toBe(1);
  });

  it("reads a nonce cut by a chunk end from the next chunk", async () => {
    const memory = Buffer.alloc(2048);
    // Ends a few digits past the first chunk's end, so only the overlap holds it whole.
    memory.write(VALID, 1024 - VALID.length + 4, "latin1");
    const { counts } = await collect(memory);
    expect([...counts]).toEqual([[VALID, 1]]);
  });

  it("agrees when the query and the login response carry the same auth", async () => {
    const memory = Buffer.alloc(4096);
    memory.write(LOGIN_AUTHZ, 100, "latin1");
    memory.write(loginResponse(), 1500, "latin1");
    const { counts } = await collect(memory);
    expect([...counts]).toEqual([[LOGIN_AUTHZ, 2]]);
  });
});

it("skips process enumeration and reads when game memory is disabled", async () => {
  const { createWin32Fake, win32ProcessMock } = await import("./win32MemoryFake");
  vi.doMock("../../services/win32Process", () => win32ProcessMock);
  const enumerate = vi.spyOn(win32ProcessMock, "enumProcessIds");
  try {
    const { readGameAuthzWin } = await import("../../services/gameMemoryWin");
    const { api } = createWin32Fake([
      { pid: 42, regions: [{ base: 0n, contents: Buffer.from(VALID + " ") }] },
    ]);
    vi.stubEnv("WFHELPER_DISABLE_GAME_MEMORY", "1");
    await expect(readGameAuthzWin(api as never)).resolves.toEqual({
      authz: null,
      reason: "process-not-found",
    });
    expect(enumerate).not.toHaveBeenCalled();
    expect(api.ReadProcessMemory.async).not.toHaveBeenCalled();
    vi.stubEnv("WFHELPER_DISABLE_GAME_MEMORY", undefined);
    await expect(readGameAuthzWin(api as never)).resolves.toMatchObject({ authz: VALID });
    expect(enumerate).toHaveBeenCalledOnce();
  } finally {
    enumerate.mockRestore();
    vi.doUnmock("../../services/win32Process");
    vi.unstubAllEnvs();
  }
});

describe("isWarframeComm", () => {
  it("matches the truncated Proton game process name", () => {
    expect(isWarframeComm("Warframe.x64.ex\n")).toBe(true);
  });

  it("rejects other processes that merely contain warframe", () => {
    expect(isWarframeComm("warframe-unfocu")).toBe(false);
    expect(isWarframeComm("WarframeLaunche")).toBe(false);
    expect(isWarframeComm("python3")).toBe(false);
  });
});
