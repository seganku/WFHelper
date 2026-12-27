import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

const windowsTest = process.platform === "win32" ? it : it.skip;
const watcher = path.resolve("scripts/warframe-watcher.ps1");

// "closed-app" has a recorded app pid whose process is gone.
const APP_PID_SCENES = new Set(["alive-app", "unreadable-app", "reused-pid", "closed-app"]);

const POWERSHELL = path.join(
  process.env.SystemRoot || "C:\\Windows",
  "System32/WindowsPowerShell/v1.0/powershell.exe",
);
const LOG_LIMIT = 262_144;

interface WatcherRun {
  status: number | null;
  launches: { file: string; style: string; step: number }[];
  queries: number;
  timeout: number | null;
  steps: number;
  heartbeats: string[];
  heartbeatLeft: boolean;
  log: string;
  previousLog: string | null;
  elapsedMs: number;
  /** Whether the process holding the mutex was still running when the watcher ended. */
  holderAlive: boolean | null;
  holderPid: number | null;
}

interface RunOptions {
  /** A heartbeat file already on disk, as another watcher would have written it. */
  heartbeat?: { revision: string; ageSeconds: number; pid?: number | "holder" };
  /** Another process holds the watcher's mutex this many seconds. */
  holdMutexSeconds?: number;
  /** Wait until the watcher logs that it is waiting on the lock before counting down holdMutexSeconds. */
  releaseAfterWait?: boolean;
  /** The holder runs a script file named warframe-watcher.ps1 with this config path on
   *  its command line, as a real watcher does. Otherwise it is a plain script. */
  holderIsWatcher?: boolean;
  /** How long the watcher run may take. */
  timeoutMs?: number;
}

/** Spawned processes not yet stopped, so a failing test never leaves one behind. */
const spawned = new Set<{ kill: () => void }>();
afterEach(() => {
  for (const child of spawned) child.kill();
  spawned.clear();
});

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const sleepSync = (ms: number): void =>
  void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** A second process owning the mutex: the watcher's own thread would re-enter it. */
function holdMutex(
  dir: string,
  configPath: string,
  seconds: number,
  asWatcher: boolean,
  waitForLog?: string,
): { pid: number; stop: () => void } {
  const ready = path.join(dir, "holder-ready");
  const holderDir = asWatcher ? path.join(dir, "holder-bin") : dir;
  fs.mkdirSync(holderDir, { recursive: true });
  const holder = path.join(holderDir, asWatcher ? "warframe-watcher.ps1" : "holder.ps1");
  fs.writeFileSync(
    holder,
    String.raw`
param([Parameter(Mandatory = $true)][string]$ConfigPath, [string]$Ready, [int]$Seconds, [string]$WaitForLog = '')
$hash = [Security.Cryptography.SHA256]::Create()
$key = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes([IO.Path]::GetFullPath($ConfigPath)))).Replace('-', '')
$mutex = New-Object Threading.Mutex($false, "Local\WFHelperWarframeWatcher-$key")
[void]$mutex.WaitOne()
[IO.File]::WriteAllText($Ready, 'ready')
if ($WaitForLog) {
    $deadline = [DateTime]::UtcNow.AddSeconds(25)
    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            if ([IO.File]::Exists($WaitForLog)) {
                $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
                $stream = New-Object IO.FileStream($WaitForLog, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
                try {
                    $reader = New-Object IO.StreamReader($stream)
                    $text = $reader.ReadToEnd()
                } finally { $stream.Dispose() }
                if ($text -like '*another watcher holds the lock*') { break }
            }
        } catch { }
        [Threading.Thread]::Sleep(50)
    }
}
[Threading.Thread]::Sleep($Seconds * 1000)
$mutex.ReleaseMutex()
`,
  );
  const child = spawn(
    POWERSHELL,
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      holder,
      "-ConfigPath",
      configPath,
      "-Ready",
      ready,
      "-Seconds",
      String(seconds),
      ...(waitForLog ? ["-WaitForLog", waitForLog] : []),
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  const handle = { kill: () => void child.kill() };
  spawned.add(handle);
  for (let waited = 0; !fs.existsSync(ready); waited += 50) {
    if (waited > 15_000) throw new Error("the mutex holder never started");
    sleepSync(50);
  }
  return { pid: child.pid!, stop: handle.kill };
}

function runWatcher(scene: string, options: RunOptions = {}): WatcherRun {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfh-watcher-test-"));
  let holder: { pid: number; stop: () => void } | null = null;
  let holderAlive: boolean | null = null;
  try {
    const executable = path.join(dir, "fixture.exe");
    const configPath = path.join(dir, "watcher.json");
    const resultPath = path.join(dir, "result.json");
    const fixturePath = path.join(dir, "fixture.json");
    const heartbeatPath = path.join(dir, "warframe-watcher-heartbeat.json");
    const logDir = path.join(dir, "logs");
    const runner = path.join(dir, "run.ps1");
    const config = {
      enabled: true,
      revision: "fixture",
      executable: scene === "bad-executable-path" ? path.join(dir, "bad|name.exe") : executable,
      arguments: ["--warframe-auto-launch"],
      appPid: APP_PID_SCENES.has(scene) ? 1234 : 0,
      exitGraceMs: ["second-game", "running-at-start-then-new"].includes(scene)
        ? 5
        : scene === "bad-grace"
          ? 0
          : 10_000,
    };
    if (!scene.startsWith("missing-executable")) {
      fs.writeFileSync(executable, "Never executed: Start-Process is a fixture function.");
    }
    if (scene !== "missing-config") {
      fs.writeFileSync(configPath, scene.includes("invalid") ? "{" : JSON.stringify(config));
    }
    if (options.holdMutexSeconds) {
      holder = holdMutex(
        dir,
        configPath,
        options.holdMutexSeconds,
        options.holderIsWatcher ?? false,
        options.releaseAfterWait ? path.join(logDir, "warframe-watcher.log") : undefined,
      );
    }
    if (options.heartbeat) {
      const beatPid = options.heartbeat.pid === "holder" ? holder!.pid : options.heartbeat.pid;
      fs.writeFileSync(
        heartbeatPath,
        JSON.stringify({
          pid: beatPid ?? 4242,
          revision: options.heartbeat.revision,
          timestamp: new Date(Date.now() - options.heartbeat.ageSeconds * 1000).toISOString(),
        }),
      );
    }
    if (scene === "log-rotation") {
      fs.mkdirSync(logDir);
      fs.writeFileSync(path.join(logDir, "warframe-watcher.log"), "x".repeat(LOG_LIMIT + 10));
      fs.writeFileSync(path.join(logDir, "warframe-watcher.old.log"), "ancient");
    }
    // A file where the log folder belongs: every log write fails.
    if (scene === "log-blocked") fs.writeFileSync(logDir, "not a folder");
    fs.writeFileSync(
      fixturePath,
      JSON.stringify({
        scene,
        config,
        configPath,
        resultPath,
        watcher,
        executable,
        heartbeatPath,
        realProcessIds: holder ? [holder.pid] : [],
        standIn: path.join(os.tmpdir(), "wfhelper-dbwin-x", "Warframe.x64.exe"),
      }),
    );
    fs.writeFileSync(
      runner,
      String.raw`
$fixture = Get-Content -LiteralPath $env:WFH_WATCHER_FIXTURE -Raw | ConvertFrom-Json
Import-Module CimCmdlets
$script:steps = 0
$script:queries = 0
$script:timeout = $null
$script:launches = @()
$script:heartbeats = @()
$script:listings = 0
# The game is first listed after the watcher's first look, unless the scene has it running from the start.
$gameAtStart = $fixture.scene -in 'running-at-start', 'running-at-start-then-new', 'closed-app'
function Get-Process {
    [CmdletBinding()] param([int]$Id)
    if ($Id -eq $PID) { return [pscustomobject]@{ SessionId = 1 } }
    if ($Id -eq 1234) {
        if ($fixture.scene -eq 'unreadable-app') { throw 'unreadable fixture process' }
        if ($fixture.scene -eq 'closed-app') { Write-Error 'no such process' -Category ObjectNotFound }
        $file = if ($fixture.scene -eq 'reused-pid') { 'C:\unrelated.exe' } else { $fixture.executable }
        return [pscustomobject]@{ SessionId = 1; Path = $file }
    }
    $script:listings++
    if ($script:listings -le 1 -and -not $gameAtStart) { return @() }
    if ($fixture.scene -in 'second-game', 'running-at-start-then-new' -and $script:steps -ge 1 -and $script:steps -le 2) { return @() }
    if ($fixture.scene -eq 'game-starts-later' -and $script:steps -lt 2) { return @() }
    $session = if ($fixture.scene -eq 'other-session') { 2 } else { 1 }
    $gameId = 600
    $started = [datetime]::new(2026, 9, 24, 12, 0, 0)
    if ($fixture.scene -eq 'running-at-start-then-new' -and $script:steps -ge 3) { $gameId = 601 }
    if ($fixture.scene -in 'applet-only', 'applet-exited' -or ($fixture.scene -in 'applet-then-game', 'reused-applet-pid' -and $script:steps -lt 2)) {
        $gameId = 500
    } elseif ($fixture.scene -eq 'reused-applet-pid') {
        $gameId = 500
        $started = $started.AddSeconds(4)
    }
    $exe = if ($fixture.scene -eq 'temp-stand-in') { $fixture.standIn } else { $null }
    return [pscustomobject]@{ ProcessName = 'Warframe.x64'; SessionId = $session; Id = $gameId; StartTime = $started; Path = $exe }
}
function Get-CimInstance {
    param([Parameter(Position = 0)]$ClassName, $Filter, $Property, $OperationTimeoutSec)
    # The kill-safety check reads the real command line of the mutex holder.
    if ($Filter -match '^ProcessId=(\d+)$' -and [int]$Matches[1] -in @($fixture.realProcessIds)) {
        return CimCmdlets\Get-CimInstance @PSBoundParameters
    }
    $script:queries++
    $script:timeout = $OperationTimeoutSec
    if ($fixture.scene -eq 'failed-command-line-query') { throw 'WMI unavailable' }
    if ($fixture.scene -eq 'timed-out-command-line-query') {
        Write-Error 'The WS-Management service cannot complete the operation within the time specified in OperationTimeout.'
    }
    if ($fixture.scene -eq 'applet-exited') { return @() }
    if ($fixture.scene -eq 'unreadable-command-line') { return [pscustomobject]@{ CommandLine = $null } }
    if ($fixture.scene -eq 'temp-stand-in-command-line') {
        return [pscustomobject]@{ CommandLine = ('"' + $fixture.standIn + '" emitter.cjs') }
    }
    $applet = $Filter -eq 'ProcessId=500' -and ($fixture.scene -ne 'reused-applet-pid' -or $script:steps -lt 2)
    $line = if ($applet) {
        '"C:\Warframe\Warframe.x64.exe" -silent -log:/Preprocess.log -graphicsDriver:dx12 -cluster:public -language:en -applet:/EE/Types/Framework/ContentUpdate'
    } else {
        '"C:\Warframe\Warframe.x64.exe" -windowMode:2 -graphicsDriver:dx12 -cluster:public -language:en -clienttype:Steam'
    }
    return [pscustomobject]@{ CommandLine = $line }
}
function Start-Process {
    param($FilePath, $ArgumentList, $WindowStyle)
    $script:launches += @{ file = $FilePath; style = $WindowStyle; step = $script:steps }
}
function Start-Sleep {
    param([int]$Seconds, [int]$Milliseconds)
    if ($Milliseconds -gt 0) {
        if ($fixture.scene -eq 'transient-invalid') {
            [IO.File]::WriteAllText($fixture.configPath, ($fixture.config | ConvertTo-Json))
        }
        return
    }
    $script:steps++
    if ([IO.File]::Exists($fixture.heartbeatPath)) { $script:heartbeats += [IO.File]::ReadAllText($fixture.heartbeatPath) }
    if ($fixture.scene -eq 'second-game') { [Threading.Thread]::Sleep(10) }
    if ($fixture.scene -eq 'missing-executable' -and $script:steps -eq 2) { [IO.File]::WriteAllText($fixture.executable, 'back') }
    if ($fixture.scene -eq 'heartbeat-refresh' -and $script:steps -eq 2) { $script:lastHeartbeatTick = [Diagnostics.Stopwatch]::GetTimestamp() - 31 * [Diagnostics.Stopwatch]::Frequency }
    # The wall clock stepped back: its notion of the last write is now in the future, while
    # the monotonic clock still shows the interval has passed.
    if ($fixture.scene -eq 'heartbeat-clock-back' -and $script:steps -eq 2) {
        $script:lastHeartbeat = [DateTime]::UtcNow.AddSeconds(600)
        $script:lastHeartbeatTick = [Diagnostics.Stopwatch]::GetTimestamp() - 31 * [Diagnostics.Stopwatch]::Frequency
    }
    if ($fixture.scene -eq 'config-garbled-midrun' -and $script:steps -eq 2) { [IO.File]::WriteAllText($fixture.configPath, '{') }
    if ($fixture.scene -eq 'config-garbled-midrun' -and $script:steps -eq 3) { [IO.File]::WriteAllText($fixture.configPath, ($fixture.config | ConvertTo-Json)) }
    if ($fixture.scene -eq 'config-removed-midrun' -and $script:steps -eq 2) { [IO.File]::Delete($fixture.configPath) }
    if ($script:steps -ge 4) {
        $fixture.config.enabled = $false
        [IO.File]::WriteAllText($fixture.configPath, ($fixture.config | ConvertTo-Json))
    }
}
if ($fixture.scene -eq 'changed-executable') {
    $fixture.config.executable = 'C:\unexpected.exe'
    [IO.File]::WriteAllText($fixture.configPath, ($fixture.config | ConvertTo-Json))
}
. $fixture.watcher -ConfigPath $fixture.configPath -ExpectedExecutable $fixture.executable
if ($LASTEXITCODE -eq 1) { exit 1 }
[IO.File]::WriteAllText($fixture.resultPath, (ConvertTo-Json -InputObject @{ launches = @($script:launches); queries = $script:queries; timeout = $script:timeout; steps = $script:steps; heartbeats = @($script:heartbeats); heartbeatLeft = [IO.File]::Exists($fixture.heartbeatPath) } -Compress))
if ($LASTEXITCODE -eq 2) { exit 2 }
`,
    );
    const started = Date.now();
    const child = spawnSync(
      POWERSHELL,
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", runner],
      {
        windowsHide: true,
        timeout: options.timeoutMs ?? 15_000,
        encoding: "utf8",
        env: { ...process.env, WFH_WATCHER_FIXTURE: fixturePath },
      },
    );
    const elapsedMs = Date.now() - started;
    if (holder) holderAlive = isAlive(holder.pid);
    if (child.error) throw child.error;
    if (child.stderr) throw new Error(child.stderr);
    const result = fs.existsSync(resultPath)
      ? (JSON.parse(fs.readFileSync(resultPath, "utf8")) as Pick<
          WatcherRun,
          "launches" | "queries" | "timeout" | "steps" | "heartbeats" | "heartbeatLeft"
        >)
      : { launches: [], queries: 0, timeout: null, steps: 0, heartbeats: [], heartbeatLeft: false };
    const readText = (file: string): string | null =>
      fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file, "utf8") : null;
    return {
      status: child.status,
      ...result,
      log: readText(path.join(logDir, "warframe-watcher.log")) ?? "",
      previousLog: readText(path.join(logDir, "warframe-watcher.old.log")),
      elapsedMs,
      holderAlive,
      holderPid: holder?.pid ?? null,
    };
  } finally {
    holder?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("packaged PowerShell watcher behavior", () => {
  windowsTest.each([
    "alive-app",
    "unreadable-app",
    "applet-only",
    "applet-exited",
    "other-session",
    "changed-executable",
    "temp-stand-in",
    "temp-stand-in-command-line",
  ])("does not launch for %s", (scene) => {
    const result = runWatcher(scene);
    expect(result.status).toBe(0);
    expect(result.launches).toEqual([]);
  });

  windowsTest.each([
    "absent-app",
    "reused-pid",
    "applet-then-game",
    "reused-applet-pid",
    "unreadable-command-line",
    "failed-command-line-query",
    "timed-out-command-line-query",
  ])("launches once for %s with a normal, visible window", (scene) => {
    const result = runWatcher(scene);
    expect(result.status).toBe(0);
    expect(result.launches).toHaveLength(1);
    expect(result.launches[0]).toMatchObject({
      file: expect.stringContaining("fixture.exe"),
    });
    // Hidden here reached the app's first ShowWindow, so its window never appeared.
    expect(result.launches[0]?.style ?? null).toBeNull();
  });

  windowsTest("recovers a transient invalid config", () => {
    expect(runWatcher("transient-invalid").status).toBe(0);
  });

  windowsTest("keeps waiting on a config that never parses instead of exiting", () => {
    const result = runWatcher("persistent-invalid");
    expect(result.status).toBe(0);
    expect(result.launches).toEqual([]);
    // Only a good config, written at the fourth sleep, ends the loop.
    expect(result.steps).toBeGreaterThanOrEqual(4);
    expect(result.log).toContain("waiting for a good config");
  });

  windowsTest("keeps the last good config while the file is being rewritten", () => {
    const result = runWatcher("config-garbled-midrun");
    expect(result.status).toBe(0);
    expect(result.steps).toBeGreaterThanOrEqual(4);
    expect(result.launches).toHaveLength(1);
    expect(result.log).toContain("keeping the last good config");
    expect(result.log).toContain("usable again");
  });

  windowsTest("treats an unusable grace period as a transient config", () => {
    const result = runWatcher("bad-grace");
    expect(result.status).toBe(0);
    expect(result.launches).toEqual([]);
    expect(result.steps).toBeGreaterThanOrEqual(4);
  });

  windowsTest("exits cleanly when the config file is gone", () => {
    const atStart = runWatcher("missing-config");
    expect(atStart.status).toBe(0);
    expect(atStart.launches).toEqual([]);
    expect(atStart.log).toContain("the config file is gone");
    const midRun = runWatcher("config-removed-midrun");
    expect(midRun.status).toBe(0);
    expect(midRun.steps).toBe(2);
    expect(midRun.log).toContain("exit: the config file is gone");
  });

  windowsTest("waits for a missing executable and launches once it is back", () => {
    const result = runWatcher("missing-executable");
    expect(result.status).toBe(0);
    expect(result.launches).toHaveLength(1);
    expect(result.launches[0]?.step).toBeGreaterThanOrEqual(2);
    expect(result.log).toContain("the executable is missing");
    expect(result.log).toContain("the executable is back");
  });

  windowsTest("never launches, and never exits, while the executable stays missing", () => {
    const result = runWatcher("missing-executable-forever");
    expect(result.status).toBe(0);
    expect(result.launches).toEqual([]);
    expect(result.steps).toBeGreaterThanOrEqual(4);
    expect(result.heartbeats.length).toBeGreaterThan(0);
  });

  windowsTest("exits non-zero, and says why, only on an unexpected error", () => {
    const result = runWatcher("bad-executable-path");
    expect(result.status).toBe(1);
    expect(result.log).toContain("exit with an error");
  });

  windowsTest("writes a heartbeat at most every 30 seconds and removes it on exit", () => {
    const result = runWatcher("alive-app");
    expect(result.status).toBe(0);
    // Four sleeps passed in well under a second, so one heartbeat covers them all.
    expect(new Set(result.heartbeats).size).toBe(1);
    const beat = JSON.parse(result.heartbeats[0]!) as {
      pid: number;
      revision: string;
      timestamp: string;
    };
    expect(beat.pid).toBeGreaterThan(0);
    expect(beat.revision).toBe("fixture");
    expect(Math.abs(Date.now() - Date.parse(beat.timestamp))).toBeLessThan(60_000);
    expect(result.heartbeatLeft).toBe(false);
  });

  windowsTest("writes a fresh heartbeat once the interval has passed", () => {
    const result = runWatcher("heartbeat-refresh");
    const stamps = [...new Set(result.heartbeats)].map((text) =>
      Date.parse((JSON.parse(text) as { timestamp: string }).timestamp),
    );
    expect(stamps).toHaveLength(2);
    expect(stamps[1]).toBeGreaterThan(stamps[0]!);
  });

  windowsTest("keeps writing heartbeats after the wall clock steps back", () => {
    const result = runWatcher("heartbeat-clock-back");
    expect(result.status).toBe(0);
    const stamps = [...new Set(result.heartbeats)].map((text) =>
      Date.parse((JSON.parse(text) as { timestamp: string }).timestamp),
    );
    expect(stamps).toHaveLength(2);
    // The stamp in the file is still the wall clock, so readers can compare it.
    expect(Math.abs(Date.now() - stamps[1]!)).toBeLessThan(60_000);
  });

  windowsTest("logs start, launch and exit, and rotates the log at 256 KB", () => {
    const run = runWatcher("absent-app");
    expect(run.log).toContain("watcher starting");
    expect(run.log).toContain("launched WFHelper");
    expect(run.log).toContain("exit: automatic launch is turned off");
    expect(run.log).not.toContain(os.userInfo().username);
    const rotated = runWatcher("log-rotation");
    expect(rotated.previousLog).toHaveLength(LOG_LIMIT + 10);
    expect(rotated.log).toContain("watcher starting");
    expect(rotated.log.length).toBeLessThan(LOG_LIMIT);
  });

  windowsTest("keeps watching when the log cannot be written", () => {
    const result = runWatcher("log-blocked");
    expect(result.status).toBe(0);
    expect(result.launches).toHaveLength(1);
  });

  windowsTest("a repeat run leaves at once while a healthy watcher holds the lock", () => {
    const result = runWatcher("absent-app", {
      holdMutexSeconds: 14,
      heartbeat: { revision: "fixture", ageSeconds: 5 },
    });
    expect(result.status).toBe(0);
    expect(result.launches).toEqual([]);
    expect(result.log).toContain("already running");
    expect(result.elapsedMs).toBeLessThan(10_000);
  });

  windowsTest.each([
    ["a retiring older revision", { revision: "older", ageSeconds: 5 }],
    ["a silent holder", { revision: "fixture", ageSeconds: 300 }],
    ["a holder without a heartbeat", undefined],
  ])(
    "takes the lock over from %s",
    (_name, heartbeat) => {
      const result = runWatcher("absent-app", {
        holdMutexSeconds: 2,
        releaseAfterWait: true,
        timeoutMs: 30_000,
        ...(heartbeat ? { heartbeat } : {}),
      });
      expect(result.status).toBe(0);
      expect(result.log).toContain("took over the lock");
      expect(result.launches).toHaveLength(1);
      expect(result.elapsedMs).toBeGreaterThan(2000);
    },
    35_000,
  );

  windowsTest(
    "stops a stuck watcher of this config and takes over from it",
    () => {
      const result = runWatcher("absent-app", {
        holdMutexSeconds: 60,
        holderIsWatcher: true,
        heartbeat: { revision: "fixture", ageSeconds: 600, pid: "holder" },
        timeoutMs: 45_000,
      });
      expect(result.status).toBe(0);
      expect(result.holderAlive).toBe(false);
      expect(result.log).toContain(`the holder, process ${result.holderPid}, is a watcher`);
      expect(result.log).toContain("replaced the stuck watcher");
      expect(result.elapsedMs).toBeGreaterThan(19_000);
      // The new instance runs as the watcher: its own heartbeat replaced the stale one.
      const beat = JSON.parse(result.heartbeats[0]!) as { pid: number; revision: string };
      expect(beat.revision).toBe("fixture");
      expect(beat.pid).not.toBe(result.holderPid);
      expect(result.launches).toHaveLength(1);
    },
    60_000,
  );

  windowsTest(
    "leaves a stale heartbeat's process alone when it is not a watcher for this config",
    () => {
      const result = runWatcher("absent-app", {
        holdMutexSeconds: 60,
        holderIsWatcher: false,
        heartbeat: { revision: "fixture", ageSeconds: 600, pid: "holder" },
        timeoutMs: 45_000,
      });
      expect(result.status).toBe(2);
      expect(result.holderAlive).toBe(true);
      expect(result.log).toContain("is not a watcher for this config");
      expect(result.log).toContain("nothing was stopped");
      expect(result.log).not.toContain("replaced the stuck watcher");
      expect(result.launches).toEqual([]);
      expect(result.heartbeats).toEqual([]);
    },
    60_000,
  );

  windowsTest.each(["running-at-start", "closed-app"])(
    "does not launch for a game that was already running when it started (%s)",
    (scene) => {
      const result = runWatcher(scene);
      expect(result.status).toBe(0);
      expect(result.launches).toEqual([]);
      expect(result.steps).toBeGreaterThanOrEqual(4);
      expect(result.log).toContain("already running when the watcher started");
    },
  );

  windowsTest("launches for a game that starts after the watcher did", () => {
    const result = runWatcher("game-starts-later");
    expect(result.status).toBe(0);
    expect(result.launches).toHaveLength(1);
    expect(result.launches[0]?.step).toBeGreaterThanOrEqual(2);
    expect(result.log).not.toContain("already running when the watcher started");
  });

  windowsTest("launches once for a new game after the one it found running has exited", () => {
    const result = runWatcher("running-at-start-then-new");
    expect(result.status).toBe(0);
    expect(result.launches).toHaveLength(1);
    expect(result.launches[0]?.step).toBeGreaterThanOrEqual(3);
  });

  windowsTest("reads each Warframe process command line once", () => {
    expect(runWatcher("applet-only").queries).toBe(1);
    expect(runWatcher("applet-then-game").queries).toBe(2);
    expect(runWatcher("reused-applet-pid").queries).toBe(2);
    expect(runWatcher("other-session").queries).toBe(0);
  });

  windowsTest("bounds the command line query so a hung WMI cannot stall the watcher", () => {
    const { timeout } = runWatcher("applet-only");
    expect(timeout).toBeGreaterThan(0);
    expect(timeout).toBeLessThanOrEqual(10);
  });

  windowsTest("rearms only after the configured absence grace", () => {
    const result = runWatcher("second-game");
    expect(result.status).toBe(0);
    expect(result.launches).toHaveLength(2);
  });
});
