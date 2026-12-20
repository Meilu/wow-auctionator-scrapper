# Uploads your SavedVariables (Auctionator.lua, AuctionatorScout.lua) to the "data" branch of this
# repository, so the online app on GitHub Pages always shows your latest data.
#
#   setup-online.bat              one-time setup: finds the files, uploads them, and adds a Windows
#                                 scheduled task that checks for changes every 10 minutes
#   sync-data.ps1                 upload now if the files changed (what the scheduled task runs)
#   sync-data.ps1 -Force          upload now even if nothing changed
#   sync-data.ps1 -Uninstall      remove the scheduled task
#
# The "data" branch holds a single commit that is replaced on every upload, so the repository does
# not grow. Your working files and the main branch are never touched. WoW writes the files when you
# log out or /reload.

param(
  [switch]$Install,
  [switch]$Uninstall,
  [switch]$Force,
  [string]$WowPath
)

$ErrorActionPreference = 'Stop'
$repo = $PSScriptRoot
$taskName = 'Auctionator Scout data sync'
$configFile = Join-Path $repo '.sync-config.json'
$stateFile = Join-Path $repo '.sync-state.json'
$logFile = Join-Path $repo 'sync-data.log'
$files = @('Auctionator.lua', 'AuctionatorScout.lua')

function Log($msg) {
  $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Write-Host $line
  $lines = @()
  if (Test-Path $logFile) { $lines = @(Get-Content $logFile -Tail 300) }
  Set-Content -Path $logFile -Value ($lines + $line) -Encoding UTF8
}

# Run git; throw with its output if it fails. Returns stdout as text.
function Invoke-Git {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $out = & git -C $repo @args 2>&1
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $old
  }
  if ($code -ne 0) { throw "git $($args -join ' ') failed:`n$($out | Out-String)" }
  return (@($out | Where-Object { $_ -is [string] }) -join "`n").Trim()
}

function Find-WowRoots {
  $candidates = @()
  foreach ($key in @(
      'HKLM:\SOFTWARE\WOW6432Node\Blizzard Entertainment\World of Warcraft',
      'HKLM:\SOFTWARE\Blizzard Entertainment\World of Warcraft')) {
    try {
      $p = (Get-ItemProperty -Path $key -ErrorAction Stop).InstallPath
      if ($p) {
        $p = $p.TrimEnd('\')
        if ((Split-Path $p -Leaf) -match '^_.+_$') { $p = Split-Path $p -Parent }
        $candidates += $p
      }
    } catch { }
  }
  $candidates += @(
    "${env:ProgramFiles(x86)}\World of Warcraft", "$env:ProgramFiles\World of Warcraft",
    'C:\World of Warcraft', 'D:\World of Warcraft', 'E:\World of Warcraft',
    'D:\Games\World of Warcraft', 'E:\Games\World of Warcraft')
  return $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique
}

# The SavedVariables folder with the most recently written Auctionator.lua (prefers _forever_)
function Find-SavedVariables([string]$root) {
  $roots = if ($root) { @($root) } else { Find-WowRoots }
  $found = @()
  foreach ($r in $roots) {
    $found += Get-ChildItem -Path (Join-Path $r '_*_\WTF\Account\*\SavedVariables\Auctionator.lua') -ErrorAction SilentlyContinue
  }
  if (-not $found) { return $null }
  $forever = @($found | Where-Object { $_.FullName -match '\\_forever_\\' })
  $pick = if ($forever) { $forever } else { $found }
  return ($pick | Sort-Object LastWriteTime -Descending | Select-Object -First 1).DirectoryName
}

function Get-Config {
  if (Test-Path $configFile) { return Get-Content $configFile -Raw | ConvertFrom-Json }
  return $null
}

function Sync([string]$svDir, [switch]$Always) {
  $paths = $files | ForEach-Object { Join-Path $svDir $_ }
  foreach ($p in $paths) { if (-not (Test-Path $p)) { throw "Missing $p. Log in, /reload, and try again." } }

  $now = Get-Date
  $infos = $paths | ForEach-Object { Get-Item $_ }
  # WoW may still be writing: wait until the files have been quiet for 30 seconds
  if ($infos | Where-Object { ($now - $_.LastWriteTime).TotalSeconds -lt 30 }) {
    Start-Sleep -Seconds 30
    $infos = $paths | ForEach-Object { Get-Item $_ }
  }
  $stamp = ($infos | ForEach-Object { '{0}:{1}:{2}' -f $_.Name, $_.Length, $_.LastWriteTimeUtc.Ticks }) -join '|'
  $state = if (Test-Path $stateFile) { Get-Content $stateFile -Raw | ConvertFrom-Json } else { $null }
  if (-not $Always -and $state -and $stamp -eq $state.stamp) {
    # Nothing new; note the check so you can see the scheduled task is running
    $state | Add-Member -NotePropertyName lastCheck -NotePropertyValue $now.ToString('o') -Force
    $state | ConvertTo-Json | Set-Content $stateFile -Encoding UTF8
    return $false
  }

  # Write the files straight into git's object store (no checkout needed)
  $blobs = @{}
  foreach ($i in $infos) { $blobs[$i.Name] = (Invoke-Git hash-object -w --no-filters -- $i.FullName) }
  $unix = { param($d) ([DateTimeOffset]$d).ToUnixTimeSeconds() }
  $meta = [ordered]@{
    synced = & $unix $now
    files  = [ordered]@{}
  }
  foreach ($i in $infos) { $meta.files[$i.Name] = [ordered]@{ written = & $unix $i.LastWriteTime; bytes = $i.Length } }
  $metaPath = Join-Path $env:TEMP 'auctionator-scout-meta.json'
  [IO.File]::WriteAllText($metaPath, ($meta | ConvertTo-Json -Depth 4))
  $blobs['meta.json'] = (Invoke-Git hash-object -w --no-filters -- $metaPath)

  # Build the tree in a temporary index (piping text into git from Windows PowerShell adds a
  # carriage return to the last file name, so no stdin here)
  $index = Join-Path $env:TEMP 'auctionator-scout-index'
  Remove-Item $index -ErrorAction SilentlyContinue
  $env:GIT_INDEX_FILE = $index
  try {
    foreach ($b in $blobs.GetEnumerator()) { Invoke-Git update-index --add --cacheinfo "100644,$($b.Value),$($b.Key)" | Out-Null }
    $tree = Invoke-Git write-tree
  } finally {
    Remove-Item Env:GIT_INDEX_FILE -ErrorAction SilentlyContinue
    Remove-Item $index -ErrorAction SilentlyContinue
  }
  $env:GIT_AUTHOR_NAME = 'Auctionator Scout sync'; $env:GIT_AUTHOR_EMAIL = 'sync@localhost'
  $env:GIT_COMMITTER_NAME = $env:GIT_AUTHOR_NAME; $env:GIT_COMMITTER_EMAIL = $env:GIT_AUTHOR_EMAIL
  $commit = (Invoke-Git commit-tree $tree -m ("SavedVariables " + $now.ToString('yyyy-MM-dd HH:mm')))
  Invoke-Git push --force --quiet origin "${commit}:refs/heads/data" | Out-Null

  @{ stamp = $stamp; commit = $commit; at = $now.ToString('o'); lastCheck = $now.ToString('o') } | ConvertTo-Json | Set-Content $stateFile -Encoding UTF8
  $sizes = ($infos | ForEach-Object { '{0} {1:N1} MB' -f $_.Name, ($_.Length / 1MB) }) -join ', '
  Log "uploaded $sizes"
  return $true
}

function Install-Task {
  $vbs = Join-Path $repo 'sync-data-hidden.vbs'
  $ps1 = Join-Path $repo 'sync-data.ps1'
  # wscript runs PowerShell without flashing a window every 10 minutes
  Set-Content -Path $vbs -Encoding ASCII -Value @(
    'Set sh = CreateObject("WScript.Shell")',
    ('sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -File ""{0}""", 0, False' -f $ps1))
  $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('"{0}"' -f $vbs)
  $every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 10)
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $every -Settings $settings `
    -Description 'Uploads Auctionator SavedVariables to GitHub for the Auctionator Scout web app.' -Force | Out-Null
}

# ---------------------------------------------------------------------------
if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host 'Scheduled task removed. The data on GitHub stays until you delete the "data" branch.'
  return
}

if ($Install) {
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw 'git was not found. Install Git for Windows first.' }
  $sv = Find-SavedVariables $WowPath
  if (-not $sv) {
    $sv = Read-Host 'SavedVariables folder not found. Paste its path (...\_forever_\WTF\Account\<ACCOUNT>\SavedVariables)'
  }
  if (-not (Test-Path (Join-Path $sv 'Auctionator.lua'))) { throw "No Auctionator.lua in $sv. Do a full scan and /reload first." }
  Write-Host "SavedVariables: $sv"
  @{ savedVariables = $sv } | ConvertTo-Json | Set-Content $configFile -Encoding UTF8

  Write-Host 'Uploading your data (GitHub may ask you to sign in)...'
  Sync $sv -Always | Out-Null
  Install-Task
  $remote = (Invoke-Git remote get-url origin)
  if ($remote -match 'github\.com[:/]([^/]+)/([^/.]+)') {
    Write-Host ''
    Write-Host ("Online app: https://{0}.github.io/{1}/" -f $Matches[1].ToLower(), $Matches[2]) -ForegroundColor Green
  }
  Write-Host "Done. Your data is uploaded every time WoW saves it (checked every 10 minutes)."
  return
}

# Plain run (scheduled task): upload if changed
try {
  $config = Get-Config
  if (-not $config) { throw 'Not set up yet: run setup-online.bat.' }
  Sync $config.savedVariables -Always:$Force | Out-Null
} catch {
  Log ("sync failed: " + $_.Exception.Message)
  exit 1
}
