param(
    [Parameter(Mandatory = $true)][string]$ConfigPath,
    [Parameter(Mandatory = $true)][string]$ExpectedExecutable
)

$ErrorActionPreference = 'Stop'
$configFile = [IO.Path]::GetFullPath($ConfigPath)
$expectedPath = [IO.Path]::GetFullPath($ExpectedExecutable)
$dataDirectory = [IO.Path]::GetDirectoryName($configFile)
$heartbeatFile = [IO.Path]::Combine($dataDirectory, 'warframe-watcher-heartbeat.json')
$logDirectory = [IO.Path]::Combine($dataDirectory, 'logs')
$logFile = [IO.Path]::Combine($logDirectory, 'warframe-watcher.log')
$logPreviousFile = [IO.Path]::Combine($logDirectory, 'warframe-watcher.old.log')
$logMaxBytes = 262144
$heartbeatIntervalSeconds = 30
# A holder whose heartbeat is younger than this is healthy, so a repeat run need
# not wait for it. One whose heartbeat is older is stuck once the lock stays held:
# the repeat run then stops it, but only after checking it is this config's watcher.
$heartbeatFreshSeconds = 120
$mutexWaitMs = 20000
# The wait for the lock after a stuck holder was stopped.
$replaceWaitMs = 10000
$hash = [Security.Cryptography.SHA256]::Create()
try { $key = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($configFile))).Replace('-', '') }
finally { $hash.Dispose() }

# Logging must never stop the watcher: every failure here is swallowed.
function Write-WatcherLog([string]$Message) {
    try {
        $text = [regex]::Replace($Message, '(?i)([a-z]:[\\/]+Users[\\/]+)[^\\/:\r\n]+', '$1[redacted]')
        $line = '{0} [{1}] {2}' -f [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ'), $PID, $text
        if (-not [IO.Directory]::Exists($logDirectory)) { [void][IO.Directory]::CreateDirectory($logDirectory) }
        try {
            $existing = New-Object IO.FileInfo $logFile
            if ($existing.Exists -and $existing.Length -ge $logMaxBytes) {
                [IO.File]::Delete($logPreviousFile)
                [IO.File]::Move($logFile, $logPreviousFile)
            }
        } catch { }
        $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
        $stream = New-Object IO.FileStream($logFile, [IO.FileMode]::Append, [IO.FileAccess]::Write, $share)
        try {
            $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($line + "`r`n")
            $stream.Write($bytes, 0, $bytes.Length)
        } finally { $stream.Dispose() }
    } catch { }
}

# Returns state 'ok' with the parsed config, 'missing' when the file is gone, or
# 'invalid' when it exists but cannot be used (being rewritten, truncated, odd values).
function Read-WatcherConfig {
    $state = 'missing'
    for ($attempt = 0; $attempt -lt 3; $attempt++) {
        try {
            if (-not [IO.File]::Exists($configFile)) {
                $state = 'missing'
            } else {
                $state = 'invalid'
                $parsed = [IO.File]::ReadAllText($configFile) | ConvertFrom-Json
                if ($parsed -is [Management.Automation.PSCustomObject]) {
                    if ($parsed.enabled -ne $true) { return @{ state = 'ok'; config = $parsed } }
                    $grace = $parsed.exitGraceMs
                    $graceUsable = ($grace -is [int] -or $grace -is [long] -or $grace -is [double]) -and $grace -gt 0 -and $grace -le 60000
                    if ($parsed.executable -is [string] -and $parsed.executable.Trim().Length -gt 0 -and $graceUsable) {
                        return @{ state = 'ok'; config = $parsed }
                    }
                }
            }
        } catch { }
        if ($attempt -lt 2) { Start-Sleep -Milliseconds 200 }
    }
    return @{ state = $state; config = $null }
}

function Test-AppRunning($Config) {
    if ($null -eq $Config.appPid -or $Config.appPid -le 0) { return $false }
    try {
        $candidate = Get-Process -Id $Config.appPid -ErrorAction Stop
        if ($candidate.SessionId -ne $sessionId) { return $false }
        if (-not $candidate.Path) { return $null }
        return [String]::Equals([IO.Path]::GetFullPath($candidate.Path), $expectedPath, [StringComparison]::OrdinalIgnoreCase)
    } catch {
        if ($_.CategoryInfo.Category -eq [Management.Automation.ErrorCategory]::ObjectNotFound) { return $false }
        return $null
    }
}

# The regression scripts run a stand-in Warframe.x64.exe from the temp folder; it is not the game.
function Get-TempRoots {
    $roots = New-Object Collections.Generic.List[string]
    $addRoot = {
        param([string]$PathValue)
        if (-not $PathValue) { return }
        $normalized = $PathValue.TrimEnd('\', '/') + '\'
        foreach ($existing in $roots) {
            if ([String]::Equals($existing, $normalized, [StringComparison]::OrdinalIgnoreCase)) { return }
        }
        $roots.Add($normalized)
    }
    try {
        $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
        & $addRoot $temp
        try {
            $folder = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($temp)
            & $addRoot $folder.Path
            & $addRoot $folder.ShortPath
        } catch { }
    } catch { }
    & $addRoot $env:TEMP
    & $addRoot $env:TMP
    return $roots
}

function Test-UnderTemp($File) {
    if (-not $File) { return $false }
    foreach ($root in $script:tempRoots) {
        if ($File.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    return $false
}

# Warframe's launcher runs Warframe.x64.exe with -applet: for its content update.
# One Win32_Process query took 150 to 290 ms on 2026-09-24, hence the cache.
function Test-GameCommandLine($Candidate) {
    $file = $null
    try { $file = [IO.Path]::GetFullPath([string]$Candidate.Path) } catch { }
    if (Test-UnderTemp $file) { return $false }
    try {
        $found = @(Get-CimInstance Win32_Process -Filter "ProcessId=$($Candidate.Id)" -Property CommandLine -OperationTimeoutSec 5)
    } catch { return $true }
    if ($found.Count -eq 0) { return $null }
    $line = $found[0].CommandLine
    if ($line -and (Test-UnderTemp $line.TrimStart().TrimStart('"'))) { return $false }
    return -not ($line -and $line.IndexOf('-applet:', [StringComparison]::OrdinalIgnoreCase) -ge 0)
}

function Get-GameState {
    try {
        $unknown = $false
        $candidates = @()
        foreach ($candidate in @(Get-Process -ErrorAction Stop)) {
            if ($candidate.ProcessName -ne 'Warframe.x64') { continue }
            try {
                if ($candidate.SessionId -eq $sessionId) { $candidates += $candidate }
            } catch { $unknown = $true }
        }
        $game = $false
        $known = @{}
        $liveKeys = @()
        foreach ($candidate in $candidates) {
            $verdictKey = "$($candidate.Id)"
            try {
                $started = $candidate.StartTime
                if ($started) { $verdictKey = "$($candidate.Id):$($started.Ticks)" }
            } catch { }
            if ($script:gameVerdicts.ContainsKey($verdictKey)) {
                $verdict = $script:gameVerdicts[$verdictKey]
            } else {
                $verdict = Test-GameCommandLine $candidate
            }
            if ($null -eq $verdict) { continue }
            $known[$verdictKey] = $verdict
            if ($verdict) { $game = $true; $liveKeys += $verdictKey }
        }
        $script:gameVerdicts = $known
        $script:gameKeys = $liveKeys
        if ($game) { return $true }
        if ($unknown) { return $null }
        return $false
    } catch { return $null }
}

# The app reads this file to tell whether the watcher is alive. Written through a
# temporary file so a reader never sees half of it. The interval is measured on the
# monotonic clock, so a change of the wall clock cannot silence the watcher; the
# timestamp inside the file stays UTC wall time, which is what readers compare it with.
$script:lastHeartbeatTick = $null
$script:heartbeatWritten = $false
$script:heartbeatFailed = $false
function Write-Heartbeat {
    $tick = [Diagnostics.Stopwatch]::GetTimestamp()
    if ($null -ne $script:lastHeartbeatTick -and ($tick - $script:lastHeartbeatTick) / [Diagnostics.Stopwatch]::Frequency -lt $heartbeatIntervalSeconds) { return }
    $script:lastHeartbeatTick = $tick
    $now = [DateTime]::UtcNow
    $temporary = "$heartbeatFile.$PID.tmp"
    try {
        $json = ConvertTo-Json -InputObject @{
            pid = $PID
            revision = "$script:revision"
            timestamp = $now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
        } -Compress
        [IO.File]::WriteAllText($temporary, $json)
        if ([IO.File]::Exists($heartbeatFile)) { [IO.File]::Replace($temporary, $heartbeatFile, [NullString]::Value) }
        else { [IO.File]::Move($temporary, $heartbeatFile) }
        $script:heartbeatWritten = $true
        $script:heartbeatFailed = $false
    } catch {
        try { [IO.File]::Delete($temporary) } catch { }
        if (-not $script:heartbeatFailed) {
            $script:heartbeatFailed = $true
            Write-WatcherLog "heartbeat write failed: $($_.Exception.Message)"
        }
    }
}

# The heartbeat file as @{ pid; revision; ageSeconds }, or $null when it is missing
# or unreadable. ageSeconds is $null when the timestamp cannot be parsed.
function Read-Heartbeat {
    try {
        $beat = [IO.File]::ReadAllText($heartbeatFile) | ConvertFrom-Json
        if ($null -eq $beat) { return $null }
        $age = $null
        $stamp = $beat.timestamp
        if ($stamp -isnot [DateTime]) {
            $parsedStamp = [DateTime]::MinValue
            $styles = [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal
            if ([DateTime]::TryParse("$stamp", [Globalization.CultureInfo]::InvariantCulture, $styles, [ref]$parsedStamp)) { $stamp = $parsedStamp } else { $stamp = $null }
        }
        if ($null -ne $stamp) { $age = ([DateTime]::UtcNow - $stamp.ToUniversalTime()).TotalSeconds }
        return @{ pid = $beat.pid; revision = "$($beat.revision)"; ageSeconds = $age }
    } catch { return $null }
}

# True when a watcher of this config's revision is alive: a repeat run from the
# sign-in task's schedule then has nothing to take over and can leave at once.
function Test-CurrentWatcherAlive($Revision) {
    $beat = Read-Heartbeat
    if ($null -eq $beat -or -not $Revision -or $beat.revision -ne "$Revision" -or $null -eq $beat.ageSeconds) { return $false }
    return [Math]::Abs($beat.ageSeconds) -le $heartbeatFreshSeconds
}

# Whether $ProcessId is a watcher for this config: a powershell.exe whose command
# line names this script and this config file (compared without regard to case).
# Returns @{ verified; reason }; any doubt, including an unreadable process, is not verified.
function Test-WatcherProcess([int]$ProcessId) {
    try {
        $found = @(Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -Property ProcessId,Name,CommandLine -OperationTimeoutSec 5)
    } catch { return @{ verified = $false; reason = "its process could not be read: $($_.Exception.Message)" } }
    if ($found.Count -eq 0) { return @{ verified = $false; reason = 'no such process is running' } }
    $name = "$($found[0].Name)"
    $line = "$($found[0].CommandLine)"
    if (-not [String]::Equals($name, 'powershell.exe', [StringComparison]::OrdinalIgnoreCase)) {
        return @{ verified = $false; reason = "it is $name, not powershell.exe" }
    }
    if ($line.IndexOf('warframe-watcher.ps1', [StringComparison]::OrdinalIgnoreCase) -lt 0) {
        return @{ verified = $false; reason = 'its command line does not name warframe-watcher.ps1' }
    }
    $matchesConfig = $line.IndexOf($configFile, [StringComparison]::OrdinalIgnoreCase) -ge 0
    if (-not $matchesConfig -and $line -match '(?i)-ConfigPath\s+(?:"([^"]+)"|''([^'']+)''|(\S+))') {
        $candidateConfig = if ($Matches[1]) { $Matches[1] } elseif ($Matches[2]) { $Matches[2] } else { $Matches[3] }
        try {
            $matchesConfig = [String]::Equals([IO.Path]::GetFullPath($candidateConfig), $configFile, [StringComparison]::OrdinalIgnoreCase)
        } catch { }
    }
    if (-not $matchesConfig) {
        return @{ verified = $false; reason = 'its command line does not name this config file' }
    }
    return @{ verified = $true; reason = '' }
}

# Called once the lock stayed held for the whole wait. Stops the holder only when its
# heartbeat is stale and it is verified to be a watcher for this config, and says
# whether the lock is worth waiting for again: 'stopped', 'alive' (a fresh heartbeat,
# so a healthy or slow holder that is left alone) or 'gave-up' (nothing was stopped).
function Stop-StuckWatcher {
    $beat = Read-Heartbeat
    if ($null -ne $beat -and $null -ne $beat.ageSeconds -and [Math]::Abs($beat.ageSeconds) -le $heartbeatFreshSeconds) {
        Write-WatcherLog "the holder's heartbeat is $([int]$beat.ageSeconds) s old, so it is not stuck; leaving it alone"
        return 'alive'
    }
    if ($null -eq $beat) {
        Write-WatcherLog 'gave up: the holder has no readable heartbeat, so it cannot be identified; nothing was stopped'
        return 'gave-up'
    }
    $ageText = if ($null -eq $beat.ageSeconds) { 'unreadable' } else { "$([int][Math]::Abs($beat.ageSeconds)) s old" }
    $holderPid = 0
    if (-not [int]::TryParse("$($beat.pid)", [ref]$holderPid) -or $holderPid -le 0 -or $holderPid -eq $PID) {
        Write-WatcherLog "gave up: the holder's heartbeat ($ageText) names no usable process id; nothing was stopped"
        return 'gave-up'
    }
    $check = Test-WatcherProcess $holderPid
    if (-not $check.verified) {
        Write-WatcherLog "gave up: process $holderPid named by the stale heartbeat ($ageText) is not a watcher for this config ($($check.reason)); nothing was stopped"
        return 'gave-up'
    }
    Write-WatcherLog "the holder, process $holderPid, is a watcher for this config and its heartbeat is stale ($ageText); stopping it"
    try {
        Stop-Process -Id $holderPid -Force -ErrorAction Stop
    } catch {
        Write-WatcherLog "gave up: process $holderPid could not be stopped: $($_.Exception.Message)"
        return 'gave-up'
    }
    return 'stopped'
}

function Enter-WatcherMutex([int]$Milliseconds) {
    try { return $mutex.WaitOne($Milliseconds) }
    catch [Threading.AbandonedMutexException] {
        Write-WatcherLog 'the previous watcher ended without releasing the lock; taking it over'
        return $true
    }
}

$gameVerdicts = @{}
# Keys (process id and start time) of the game processes seen on the latest poll.
$gameKeys = @()
$revision = $null
$tempRoots = @(Get-TempRoots)
$mutex = New-Object Threading.Mutex($false, "Local\WFHelperWarframeWatcher-$key")
$ownsMutex = $false
try {
    Write-WatcherLog "watcher starting; config=$([IO.Path]::GetFileName($configFile)) executable=$expectedPath"
    $first = Read-WatcherConfig
    if ($first.state -eq 'missing') {
        Write-WatcherLog 'exit: the config file is gone'
        exit 0
    }
    if ($first.state -eq 'ok' -and $first.config.enabled -ne $true) {
        Write-WatcherLog 'exit: automatic launch is turned off'
        exit 0
    }
    $startRevision = if ($first.state -eq 'ok') { "$($first.config.revision)" } else { '' }
    Write-WatcherLog "config revision=$(if ($startRevision) { $startRevision.Substring(0, [Math]::Min(12, $startRevision.Length)) } else { 'unreadable' })"
    # The sign-in task also runs this script on a schedule. Another holder of the
    # same revision with a fresh heartbeat is a healthy watcher, so that run leaves
    # at once. Any other holder is one retiring after an update (older revision) or
    # one that has not written its first heartbeat, so wait for it to let go. A holder
    # that is still there after the wait with a stale heartbeat is stuck: it is stopped
    # if it is verified to be this config's watcher (exit 2 when that cannot be done).
    $ownsMutex = Enter-WatcherMutex 0
    if (-not $ownsMutex) {
        if (Test-CurrentWatcherAlive $startRevision) {
            Write-WatcherLog 'exit: another watcher with this revision is already running'
            exit 0
        }
        Write-WatcherLog "another watcher holds the lock; waiting up to $($mutexWaitMs / 1000) s for it to finish"
        $waitStart = [DateTime]::UtcNow
        $ownsMutex = Enter-WatcherMutex $mutexWaitMs
        $waited = [int]([DateTime]::UtcNow - $waitStart).TotalMilliseconds
        if ($ownsMutex) {
            Write-WatcherLog "took over the lock after $waited ms"
        } else {
            Write-WatcherLog "the other watcher still holds the lock after $waited ms"
            $outcome = Stop-StuckWatcher
            if ($outcome -eq 'alive') {
                Write-WatcherLog 'exit: the other watcher still holds the lock but its heartbeat is fresh'
                exit 0
            }
            if ($outcome -ne 'stopped') {
                Write-WatcherLog 'exit: the other watcher holds the lock and was left running'
                exit 2
            }
            $waitStart = [DateTime]::UtcNow
            $ownsMutex = Enter-WatcherMutex $replaceWaitMs
            $waited = [int]([DateTime]::UtcNow - $waitStart).TotalMilliseconds
            if (-not $ownsMutex) {
                Write-WatcherLog "exit: the lock was still held $waited ms after the stuck watcher was stopped"
                exit 2
            }
            Write-WatcherLog "replaced the stuck watcher; took over the lock after $waited ms"
        }
    }
    $sessionId = (Get-Process -Id $PID -ErrorAction Stop).SessionId
    # Known before the first heartbeat, which carries it for repeat runs to compare.
    $settled = Read-WatcherConfig
    if ($settled.state -eq 'ok') { $revision = $settled.config.revision }
    $launchedForSession = $false
    # A watcher launches WFHelper only for a game it saw start. The game processes that
    # were already running when it began are noted once and never launch anything: a
    # replacement watcher (the 10-minute registration after a crash, a stuck-watcher
    # takeover) must not open the app in the middle of a game the user closed it for.
    $existingGames = @{}
    $baselined = $false
    function Set-GameBaseline($State) {
        if ($script:baselined -or $null -eq $State) { return }
        $script:baselined = $true
        foreach ($existingKey in @($script:gameKeys)) { $script:existingGames[$existingKey] = $true }
        if ($script:existingGames.Count -gt 0) {
            Write-WatcherLog 'Warframe was already running when the watcher started; it will launch WFHelper only for a game that starts later'
        }
    }
    Set-GameBaseline (Get-GameState)
    $absentSince = $null
    $lastGood = $null
    $configProblem = $false
    $executableMissing = $false
    $nextLaunchAttempt = [DateTime]::MinValue
    $exitReason = $null
    while ($true) {
        Write-Heartbeat
        $read = Read-WatcherConfig
        if ($read.state -eq 'missing') { $exitReason = 'the config file is gone'; break }
        if ($read.state -eq 'invalid') {
            # Kept: the app rewrites this file in place, and an update can leave it half written.
            if (-not $configProblem) {
                $configProblem = $true
                Write-WatcherLog "the config file cannot be used; $(if ($lastGood) { 'keeping the last good config' } else { 'waiting for a good config' }) and retrying"
            }
            if ($null -eq $lastGood) { Start-Sleep -Seconds 2; continue }
            $config = $lastGood
        } else {
            if ($configProblem) {
                $configProblem = $false
                Write-WatcherLog 'the config file is usable again'
            }
            $config = $read.config
            if ($config.enabled -eq $true) { $lastGood = $config }
        }
        if ($config.enabled -ne $true) { $exitReason = 'automatic launch is turned off'; break }
        if ($null -eq $revision) { $revision = $config.revision }
        if ($config.revision -ne $revision) { $exitReason = 'a newer watcher revision took over'; break }
        if (-not [String]::Equals([IO.Path]::GetFullPath($config.executable), $expectedPath, [StringComparison]::OrdinalIgnoreCase)) {
            $exitReason = "the configured executable is $($config.executable), not this install's"
            break
        }
        # An update replaces the executable: wait it out, never launch a missing file.
        if (-not [IO.File]::Exists($expectedPath)) {
            if (-not $executableMissing) {
                $executableMissing = $true
                Write-WatcherLog 'the executable is missing (an update may be running); waiting for it'
            }
            Start-Sleep -Seconds 2
            continue
        }
        if ($executableMissing) {
            $executableMissing = $false
            Write-WatcherLog 'the executable is back'
        }
        $game = Get-GameState
        Set-GameBaseline $game
        if ($null -eq $game) {
            $absentSince = $null
        } elseif ($game) {
            $absentSince = $null
            $newGame = $false
            foreach ($liveKey in @($gameKeys)) {
                if (-not $existingGames.ContainsKey($liveKey)) { $newGame = $true }
            }
            if ($newGame -and -not $launchedForSession -and [DateTime]::UtcNow -ge $nextLaunchAttempt) {
                $appRunning = Test-AppRunning $config
                if ($null -eq $appRunning) { Start-Sleep -Seconds 2; continue }
                if (-not $appRunning) {
                    try {
                        Start-Process -FilePath $expectedPath -ArgumentList $config.arguments | Out-Null
                        Write-WatcherLog 'Warframe is running; launched WFHelper'
                    } catch {
                        Write-WatcherLog "launching WFHelper failed: $($_.Exception.Message)"
                        $nextLaunchAttempt = [DateTime]::UtcNow.AddSeconds(10)
                        Start-Sleep -Seconds 2
                        continue
                    }
                } else {
                    Write-WatcherLog 'Warframe is running; WFHelper is already open'
                }
                $launchedForSession = $true
            }
        } else {
            if ($null -eq $absentSince) { $absentSince = [DateTime]::UtcNow }
            if (([DateTime]::UtcNow - $absentSince).TotalMilliseconds -ge $config.exitGraceMs) { $launchedForSession = $false }
        }
        Start-Sleep -Seconds 2
    }
    Write-WatcherLog "exit: $exitReason"
} catch {
    Write-WatcherLog "exit with an error: $($_.Exception.Message)"
    exit 1
} finally {
    if ($ownsMutex) {
        # Gone before the lock is released, so a successor never has its own file removed.
        if ($script:heartbeatWritten) { try { [IO.File]::Delete($heartbeatFile) } catch { } }
        try { $mutex.ReleaseMutex() } catch { }
    }
    $mutex.Dispose()
}
