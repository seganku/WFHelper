import fs from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rest = vi.fn(async () => {});

vi.mock("../../services/scanPace", () => ({ createScanPacer: () => ({ rest }) }));

import { scanGameMemoryLinux, type MemoryScanVisitor } from "../../services/gameMemoryAuthz";

// One private anonymous rw region of three 16 MiB chunks' worth of address space.
const MAPS = "10000000-13000000 rw-p 00000000 00:00 0\n";

function fakeProc() {
  vi.spyOn(fs, "readdirSync").mockReturnValue(["1", "4242", "self"] as never);
  vi.spyOn(fs, "readFileSync").mockImplementation(((path: string) => {
    if (path === "/proc/4242/comm") return "Warframe.x64.exe\n";
    if (path === "/proc/4242/statm") return "900000 300000 1000 1 0 500000 0\n";
    throw new Error(`ENOENT ${path}`);
  }) as never);
  vi.spyOn(fs.promises, "readFile").mockImplementation((async (path: string) => {
    if (path === "/proc/4242/maps") return MAPS;
    throw new Error(`ENOENT ${path}`);
  }) as never);
  vi.spyOn(fs.promises, "open").mockResolvedValue({
    read: async (buf: Buffer, offset: number, length: number) => {
      buf.fill(0, offset, offset + length);
      return { bytesRead: length, buffer: buf };
    },
    close: async () => {},
  } as never);
}

function countingVisitor() {
  const chunk = vi.fn();
  return { visitor: { chunk } as MemoryScanVisitor, chunk };
}

describe("Linux game-memory scan pacing", () => {
  beforeEach(fakeProc);
  afterEach(() => {
    rest.mockClear();
    vi.restoreAllMocks();
  });

  it("rests after every chunk it reads", async () => {
    const { visitor, chunk } = countingVisitor();

    const scan = await scanGameMemoryLinux(visitor);

    expect(scan.failure).toBeNull();
    expect(chunk.mock.calls.length).toBeGreaterThan(1);
    expect(rest.mock.calls.length).toBeGreaterThanOrEqual(chunk.mock.calls.length);
  });

  it("never rests when the caller asks for an unpaced scan", async () => {
    const { visitor, chunk } = countingVisitor();

    await scanGameMemoryLinux(visitor, { paced: false });

    expect(chunk.mock.calls.length).toBeGreaterThan(1);
    expect(rest).not.toHaveBeenCalled();
  });
});
