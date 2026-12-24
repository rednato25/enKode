<#
  Verdict for Dolby Vision: is it worth baking the EL (FEL) or do you take only BL + RPU.
  Usage:  dvcheck.bat "remux.mkv" [1080p|2160p]
  Also accepts the <remux>.mkv_temp folder, or directly a .rpu file.
#>
param(
    [Parameter(Mandatory = $true)][string]$File,
    [string]$Target = "1080p"
)

$ErrorActionPreference = "Stop"
$tools = Split-Path $PSScriptRoot -Parent
$dovi = Join-Path $tools "dovi_tool.exe"
$ffprobe = Join-Path $tools "audio\ffprobe.exe"
if (-not (Test-Path -LiteralPath $ffprobe)) { $ffprobe = 'ffprobe' }

if (-not (Test-Path $File)) { Write-Host "Not found: $File" -ForegroundColor Red; exit 1 }
if (-not (Test-Path $dovi)) { Write-Host "Missing dovi_tool.exe" -ForegroundColor Red; exit 1 }

# where the RPU is
$rpu = $null
$video = $null
if (Test-Path $File -PathType Container) {
    $rpu = Get-ChildItem -LiteralPath $File -Filter "*.rpu" -File | Select-Object -First 1
    if ($rpu) { $rpu = $rpu.FullName }
}
elseif ($File -like "*.rpu") { $rpu = $File }
elseif ($File -like "*.hevc" -or $File -like "*.h265") { $rpu = $File }
else {
    $video = $File
    # TEMP/<name>.mkv_temp (or <name>.mkv.mkv_temp) is the baked source output
    foreach ($tempDir in @([IO.Path]::ChangeExtension($File, ".mkv_temp"), "$File.mkv_temp")) {
        if (-not (Test-Path $tempDir)) { continue }
        $cand = Get-ChildItem -LiteralPath $tempDir -Filter "*.rpu" -File |
                Where-Object { $_.Name -notmatch "Modified|Trimmed" } | Select-Object -First 1
        if ($cand) { $rpu = $cand.FullName; break }
    }
}

# resolution, from the video file
$w = $h = 0; $transfer = ""
if ($video) {
    $probe = & $ffprobe -v error -select_streams v:0 -show_entries stream=width,height,color_transfer -of csv=p=0 $video
    $parts = ($probe -split ",")
    if ($parts.Count -ge 3) { $w = [int]$parts[0]; $h = [int]$parts[1]; $transfer = $parts[2].Trim() }
}

Write-Host ""
if ($video) { Write-Host "File: $(Split-Path $video -Leaf)" }
if ($w) { Write-Host "Video: $w x $h$(if ($transfer) { ", transfer $transfer" })" }

if (-not $rpu) {
    if ($transfer -eq "smpte2084" -or $transfer -eq "arib-std-b67") {
        Write-Host ""
        Write-Host "VERDICT: HDR without Dolby Vision (no RPU found)." -ForegroundColor Yellow
        Write-Host "  Nothing to bake. Use only HDR10 in the encode and check MaxCLL in MediaInfo."
    }
    else {
        Write-Host ""
        Write-Host "VERDICT: SDR, without Dolby Vision. Nothing to do." -ForegroundColor Yellow
    }
    exit 0
}

Write-Host "RPU: $(Split-Path $rpu -Leaf)"
$info = & $dovi info -i $rpu -s 2>&1 | Out-String

$profile = $null; $elType = $null; $cllL1 = $null; $cllL6 = $null; $md = $null
if ($info -match 'Profile:\s*(\d+)(?:\s*\((FEL|MEL)\))?') {
    $profile = [int]$Matches[1]
    if ($Matches[2]) { $elType = $Matches[2].ToUpper() }
}
if ($info -match 'L1\):\s*MaxCLL:\s*([\d.]+)') { $cllL1 = [double]$Matches[1] }
$m6 = [regex]::Match($info, 'L6 metadata[\s\S]{0,300}?MaxCLL:\s*([\d.]+)')
if ($m6.Success) { $cllL6 = [double]$m6.Groups[1].Value }
if ($info -match 'RPU mastering display:\s*([\d./]+)\s*nits') { $md = $Matches[1] }

# L1 = actual content luminance; L6 is often disc metadata (10000/9588) and lies
$cll = if ($cllL1) { $cllL1 } elseif ($cllL6) { $cllL6 } else { $null }

Write-Host "DV: profile $profile$(if ($elType) { " ($elType)" })"
if ($md) { Write-Host "Mastering display: $md nits" }
if ($cllL1) { Write-Host "MaxCLL from RPU (L1): $cllL1 nits" }
if ($cllL6) { Write-Host "MaxCLL from L6: $cllL6 nits" }
Write-Host "Target: $Target"
Write-Host ""

$bake = $false
$why = ""

switch ($profile) {
    5 {
        Write-Host "VERDICT: Profile 5." -ForegroundColor Yellow
        Write-Host "  P5 has no HDR10 BL, so nothing is baked. For a compatible release"
        Write-Host "  convert to 8.1 with dovi_tool convert, not with FelBaker."
        exit 0
    }
    8 {
        Write-Host "VERDICT: Profile 8 (BL + RPU, no enhancement layer)." -ForegroundColor Green
        Write-Host "  Nothing to bake. Take the RPU and encode normally."
        exit 0
    }
    7 {
        if ($elType -eq "MEL") {
            Write-Host "VERDICT: Profile 7 MEL." -ForegroundColor Green
            Write-Host "  The EL is empty (minimum enhancement layer), so baking has nothing to add."
            Write-Host "  Take BL + RPU, and in the description write that the source was MEL."
            exit 0
        }
        # FEL is always baked, regardless of nits or resolution.
        $nit = if ($cll) { "$cll nits" } else { "unknown" }
        Write-Host "VERDICT: Profile 7 FEL (MaxCLL $nit, target $Target). FEL is ALWAYS baked." -ForegroundColor Yellow
        Write-Host "  The nits only show how big the visual gain is; at 1080p it is small, but the rule is to bake it."
        Write-Host "  FEL baking is done by film encode (film new sets bake: true for P7 FEL)"
        Write-Host "  (see 03 - FEL baking, ch. 8)"
        exit 0
    }
    default {
        Write-Host "VERDICT: unknown DV profile ($profile). Check manually with dovi_tool info." -ForegroundColor Red
        exit 1
    }
}
