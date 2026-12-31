# Read-only. Emit the current owner's UTC creation time only when it cannot
# have written this lock. Failure to obtain evidence leaves ownership unknown.
param(
    [Parameter(Mandatory=$true)][string]$ServiceHome,
    [Parameter(Mandatory=$true)][int]$RecordedPid
)
$ErrorActionPreference = 'Stop'
try {
    $lockFile = Get-Item -LiteralPath (Join-Path $ServiceHome 'server.lock') -Force
    if ($RecordedPid -le 0 -or ($lockFile.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return }
    $lock = [IO.File]::ReadAllText($lockFile.FullName) | ConvertFrom-Json
    if ($RecordedPid -ne $lock.pid -or !$lock.startedAt) { return }
    # Windows PowerShell 5.1 leaves ISO strings intact. PowerShell 7 can parse them.
    $stamp = if ($lock.startedAt -is [datetime]) {
        $lock.startedAt.ToUniversalTime()
    } else {
        [datetime]::ParseExact($lock.startedAt, "yyyy-MM-dd'T'HH:mm:ss.fff'Z'",
            [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal).ToUniversalTime()
    }
    $infoFile = $null
    $infoPath = Join-Path $ServiceHome 'server.json'
    if (Test-Path -LiteralPath $infoPath) {
        $infoFile = Get-Item -LiteralPath $infoPath -Force
        if ($infoFile.Attributes -band [IO.FileAttributes]::ReparsePoint) { return }
        $info = [IO.File]::ReadAllText($infoPath) | ConvertFrom-Json
        if ($RecordedPid -ne $info.pid -or $info.home -ne $lockFile.DirectoryName -or
            !($info.url -match '^http://127\.0\.0\.1:(\d{1,5})$')) { return }
        $port = [int]$Matches[1]
        if ($port -lt 1 -or $port -gt 65535) { return }
        $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
        if ($listeners.Port -contains $port) { return }
    }
    # CreationDate is available for many processes whose Get-Process.StartTime
    # is inaccessible. Allow for clock granularity and require the files to agree.
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$RecordedPid" -OperationTimeoutSec 2
    $created = $owner.CreationDate.ToUniversalTime()
    $limit = $created.AddSeconds(-2)
    if ($stamp -ge $limit -or $lockFile.LastWriteTimeUtc -ge $limit -or
        ($infoFile -and $infoFile.LastWriteTimeUtc -ge $limit)) { return }
    $created.ToString('o')
} catch { return }
