# Links the AuctionatorScout addon from this repository into World of Warcraft
# using a directory junction, so `git pull` updates the addon automatically.
#
# Usage: double-click install-addon.bat, or
#   powershell -ExecutionPolicy Bypass -File install-addon.ps1 [-WowPath "D:\Games\World of Warcraft"] [-Flavor _classic_era_]

param(
  [string]$WowPath,
  [string]$Flavor
)

$ErrorActionPreference = 'Stop'
$addonName = 'AuctionatorScout'
$source = Join-Path $PSScriptRoot "addon\$addonName"

if (-not (Test-Path (Join-Path $source "$addonName.toc"))) {
  throw "Could not find $source. Run this script from the root of the cloned repository."
}

function Find-WowRoot {
  $candidates = @()
  foreach ($key in @(
      'HKLM:\SOFTWARE\WOW6432Node\Blizzard Entertainment\World of Warcraft',
      'HKLM:\SOFTWARE\Blizzard Entertainment\World of Warcraft')) {
    try {
      $p = (Get-ItemProperty -Path $key -ErrorAction Stop).InstallPath
      if ($p) {
        $p = $p.TrimEnd('\')
        # InstallPath usually points at a game folder such as ...\World of Warcraft\_retail_
        if ((Split-Path $p -Leaf) -match '^_.+_$') { $p = Split-Path $p -Parent }
        $candidates += $p
      }
    } catch { }
  }
  $candidates += @(
    "${env:ProgramFiles(x86)}\World of Warcraft",
    "$env:ProgramFiles\World of Warcraft",
    'C:\World of Warcraft', 'D:\World of Warcraft', 'E:\World of Warcraft',
    'D:\Games\World of Warcraft', 'E:\Games\World of Warcraft'
  )
  foreach ($c in $candidates) {
    if ($c -and (Test-Path $c) -and (Get-ChildItem $c -Directory | Where-Object { $_.Name -match '^_.+_$' })) {
      return $c
    }
  }
  return $null
}

if (-not $WowPath) { $WowPath = Find-WowRoot }
if (-not $WowPath) {
  $WowPath = Read-Host 'World of Warcraft folder not found. Paste its path (the folder that contains _retail_, _classic_era_, ...)'
}
if (-not (Test-Path $WowPath)) { throw "Folder not found: $WowPath" }
Write-Host "World of Warcraft: $WowPath"

$flavors = @(Get-ChildItem $WowPath -Directory | Where-Object { $_.Name -match '^_.+_$' } | Select-Object -ExpandProperty Name)
if ($Flavor) {
  $chosen = @($Flavor)
} elseif ($flavors.Count -eq 1) {
  $chosen = $flavors
} else {
  Write-Host ''
  Write-Host 'Which game version(s) should get the addon?'
  for ($i = 0; $i -lt $flavors.Count; $i++) { Write-Host ("  {0}) {1}" -f ($i + 1), $flavors[$i]) }
  Write-Host '  a) all of them'
  $answer = Read-Host 'Choice'
  if ($answer -eq 'a') { $chosen = $flavors }
  else { $chosen = @($answer -split '[ ,]+' | Where-Object { $_ } | ForEach-Object { $flavors[[int]$_ - 1] }) }
}

foreach ($f in $chosen) {
  $addons = Join-Path $WowPath "$f\Interface\AddOns"
  if (-not (Test-Path $addons)) { New-Item -ItemType Directory -Path $addons -Force | Out-Null }
  $target = Join-Path $addons $addonName

  if (Test-Path $target) {
    $item = Get-Item $target -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      # Existing link: remove only the link itself, never the files it points to
      cmd /c rmdir "$target" | Out-Null
    } else {
      # A copied folder from before: move it out of AddOns as a backup
      $backup = Join-Path $WowPath ("$f\Interface\$addonName-backup-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
      Move-Item $target $backup
      Write-Host "Moved the old copy to $backup"
    }
  }

  try {
    New-Item -ItemType Junction -Path $target -Target $source | Out-Null
  } catch {
    cmd /c mklink /J "$target" "$source" | Out-Null
  }
  if (-not (Test-Path (Join-Path $target "$addonName.toc"))) {
    throw "Could not create the link in $addons. Try running install-addon.bat as administrator."
  }
  Write-Host "Linked $target -> $source" -ForegroundColor Green
}

Write-Host ''
Write-Host 'Done. From now on: git pull, then /reload in game.'
