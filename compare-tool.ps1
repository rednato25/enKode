# Compare N video files in VSView, with a separate tab for each + an interleaved tab.
#   11-compare.bat "a.mkv" "b.mkv" "c.mkv"
#   11-compare.bat "folder"
#   11-compare.bat "a.mkv" "b.mkv" -Crop "42,42,0,0"
#   11-compare.bat "remux.mkv|Source" "mine.mkv|Mine" "other.mkv|Other"   (names you set)
# Arguments are parsed manually so they do not depend on PowerShell parameter binding.
#
# The outputs in the .vpy (tab order in VSView):
#   0..N     one tab per file, with the name, frame and picture type burned into the corner
#   with -Interleave, COMPARE is put first (one frame from each file)
# Tab names come from vsview.set_output(); in vspipe (without the vsview module)
# it falls back automatically to set_output(index).

$OutDir = ''
$Crop = ''
$CropFirst = $false   # the crop is in the first file's pixels (film compare: the film source)
$Width = 0
$NoLabels = $false
$Tonemap = $true   #: HDR is shown tonemapped (SDR), as on slow.pics; -NoTonemap = raw HDR
$NoInterleave = $true   # default: only separate tabs, without interleaved COMPARE
$NoOpen = $false
$KeepOpen = $false
$Interactive = $false
$InputFiles = New-Object System.Collections.Generic.List[string]

$i = 0
while ($i -lt $args.Count) {
    $a = [string]$args[$i]
    switch -Regex ($a) {
        '^-{1,2}OutDir$'  { $i++; $OutDir = [string]$args[$i] }
        '^-{1,2}Crop$'    { $i++; $Crop = [string]$args[$i] }
        '^-{1,2}CropFirst$' { $CropFirst = $true }
        '^-{1,2}Width$'   { $i++; $Width = [int]$args[$i] }
        '^-{1,2}NoLabels$' { $NoLabels = $true }
        '^-{1,2}NoOpen$' { $NoOpen = $true }
        '^-{1,2}NoInterleave$' { $NoInterleave = $true }
        '^-{1,2}AllOutputs$' { $NoInterleave = $false }   # kept for compatibility
        '^-{1,2}Interleave$' { $NoInterleave = $false }   # adds the COMPARE tab, one frame from each file
        '^-{1,2}KeepOpen$' { $KeepOpen = $true }
        '^-{1,2}Tonemap$' { $Tonemap = $true }
        '^-{1,2}NoTonemap$' { $Tonemap = $false }   # raw HDR; tonemap remains only when mixing HDR with SDR
        default { if ($a -and -not $a.StartsWith('-')) { $InputFiles.Add($a) } }
    }
    $i++
}

$ErrorActionPreference = 'Stop'

# ===================== TOP-LEFT LABEL (edit here) =====================
# sizes are relative to the image height so the label looks the same at 1080p and 2160p
$LabelFont       = 'C:/Windows/Fonts/arialbd.ttf'   # title font (any .ttf in C:\Windows\Fonts)
$LabelFontSmall  = 'C:/Windows/Fonts/arial.ttf'     # font for Frame / Picture type
$LabelSize       = 30     # title: image height / 30 (smaller number = larger text)
$LabelSmall      = 0.50   # small text, relative to the title
$LabelPad        = 0.45   # margin distance (left and top), relative to the title
$LabelGap        = 0.30   # space between the title and "Frame ...", relative to the title
$LabelLineGap    = 1.1   # distance between "Frame" and "Picture type" (1.0 = touching)
$LabelStroke     = 14     # black outline: title / 14 (smaller number = thicker outline)
$LabelColor      = '255,255,255'   # title color (R,G,B)
$LabelSmallColor = '235,235,235'   # small text color
$LabelShowInfo   = $true  # $false = name only, without Frame / Picture type
# ===================================================================================
if ($OutDir) { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }

# crop: "top,bottom,left,right"
$CropL = 0; $CropR = 0; $CropT = 0; $CropB = 0
if ($Crop -and $Crop -match '^\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*$') {
    $CropT = [int]$Matches[1]; $CropB = [int]$Matches[2]; $CropL = [int]$Matches[3]; $CropR = [int]$Matches[4]
}
$ToolsDir = $PSScriptRoot
$PythonExe = Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Python\pythoncore-3.*-64\python.exe') -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
if (-not $PythonExe) { $PythonExe = 'python.exe' }
$FfmpegBin = ''
try {
    $tp = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'tool_paths.json') | ConvertFrom-Json
    if ($tp.tools_dir) { $ToolsDir = [string]$tp.tools_dir }
    if ($tp.python) { $PythonExe = [string]$tp.python }
    if ($tp.ffmpeg_bin) { $FfmpegBin = [string]$tp.ffmpeg_bin }
} catch { }
$live = Join-Path (Split-Path $PSScriptRoot -Parent) '_tools'      # a dev checkout uses the plugins of the live folder
if (-not (Test-Path (Join-Path $ToolsDir 'vsplugins')) -and (Test-Path (Join-Path $live 'vsplugins'))) { $ToolsDir = $live }
if (-not $FfmpegBin) { $FfmpegBin = Join-Path $ToolsDir 'audio' }
$BESTSOURCE = Join-Path $ToolsDir 'vsplugins\bestsource.dll'
$FFMS2 = Join-Path $ToolsDir 'vsplugins\ffms2\ffms2.dll'
$FFMSINDEX = Join-Path $ToolsDir 'vsplugins\ffms2\ffmsindex.exe'
$VSPIPE = Join-Path (Split-Path $PythonExe -Parent) 'Scripts\vspipe.exe'
$PLACEBO = Join-Path $ToolsDir 'vsplugins\libvs_placebo.dll'
$FFPROBE = Join-Path $FfmpegBin 'ffprobe.exe'
if (-not (Test-Path $FFPROBE)) { $FFPROBE = 'ffprobe' }

function Probe([string]$f) {
    if ($f -match '(?i)\.vpy$') {
        # VapourSynth script (e.g. bake.vpy = baked source): size and frames from vspipe --info
        $eapPrev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        try { $vi = & $VSPIPE --info $f 2>$null | Out-String } finally { $ErrorActionPreference = $eapPrev }
        $w = if ($vi -match 'Width:\s*(\d+)') { [int]$Matches[1] } else { 0 }
        $h = if ($vi -match 'Height:\s*(\d+)') { [int]$Matches[1] } else { 0 }
        $nf = if ($vi -match 'Frames:\s*(\d+)') { [int]$Matches[1] } else { 0 }
        return [pscustomobject]@{ Path = $f; W = $w; H = $h; Fps = '24000/1001'; Dur = [double]($nf * 1001 / 24000.0) }
    }
    # Two-program m2ts files return one value per program; use the first value.
    $w = @(& $FFPROBE -v error -select_streams v:0 -show_entries stream=width -of default=nw=1:nk=1 $f)[0]
    $h = @(& $FFPROBE -v error -select_streams v:0 -show_entries stream=height -of default=nw=1:nk=1 $f)[0]
    $fr = @(& $FFPROBE -v error -select_streams v:0 -show_entries stream=r_frame_rate -of default=nw=1:nk=1 $f)[0]
    $dur = @(& $FFPROBE -v error -show_entries format=duration -of default=nw=1:nk=1 $f)[0]
    [pscustomobject]@{ Path = $f; W = [int]$w; H = [int]$h; Fps = ([string]$fr).Trim(); Dur = [double]($dur -as [double]) }
}

# frames of $e per frame of $first: 25/24 for a 24 fps film stored as 25 fps with doubled frames (same duration),
# 1 for the same frames played faster (same frame count)
function Speed($e, $first) {
    $f = @($e, $first | ForEach-Object { if ($_.Fps -match '^(\d+)/(\d+)$' -and [int]$Matches[2]) { [double]$Matches[1] / [double]$Matches[2] } else { 0.0 } })
    if (-not $f[0] -or -not $f[1] -or $e.Dur -le 0 -or $first.Dur -le 0) { return 1.0 }
    $r = $f[0] / $f[1]
    if ([math]::Abs($r - 1) -lt 0.01) { return 1.0 }
    $time = [math]::Abs([math]::Log($e.Dur / $first.Dur))
    $count = [math]::Abs([math]::Log($e.Dur * $f[0] / ($first.Dur * $f[1])))
    if ($time -lt $count) { return $r }
    return 1.0
}

# short name, used both on the tab and as the burned-in label
function ShortName([string]$path) {
    $n = [IO.Path]::GetFileNameWithoutExtension($path)
    if ($n -match '^(?i)(crf|abr)[_-]?(\d+(?:[.,]\d+)?)$') {
        return (($Matches[1].ToUpper()) + ' ' + ($Matches[2] -replace ',', '.'))
    }
    if ($n -match '(?i)remux') { return 'REMUX' }
    if ($n -match '(?i)-nogroup$') { return 'NoGroup' }
    if ($n -match '-([A-Za-z0-9]{3,18})$') { return $Matches[1] }
    if ($n.Length -gt 26) { return $n.Substring(0, 26) }
    return $n
}

if ($InputFiles.Count -eq 0) {
    $Interactive = $true
    Write-Host ""
    Write-Host "  VIDEO COMPARISON" -ForegroundColor Cyan
    Write-Host "  Add the files one by one, or a whole folder." -ForegroundColor Gray
    Write-Host "  Press Enter on an empty line when done." -ForegroundColor Gray
    Write-Host ""
    while ($true) {
        $linie = Read-Host "file or folder"
        if (-not $linie) { break }
        $linie = $linie.Trim().Trim('"').Trim("'")
        if (Test-Path -LiteralPath $linie) { $InputFiles.Add($linie) }
        else { Write-Host "  does not exist: $linie" -ForegroundColor Yellow }
    }
    if ($InputFiles.Count -ge 2) {
        $l = Read-Host "Burn labels into the image? (Enter = yes, n = no)"
        if ($l -match '^[nN]') { $NoLabels = $true }
        $o = Read-Host "Folder for compare.vpy (Enter = next to the files)"
        if ($o) {
            $o = $o.Trim().Trim('"')
            if (Test-Path -LiteralPath $o -PathType Container) { $OutDir = $o }
            else { Write-Host "  folder does not exist, writing next to the files" -ForegroundColor Yellow }
        }
    }
    # re-parse the crop if it was given interactively
    if ($Crop -match '^\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*$') {
        $CropT = [int]$Matches[1]; $CropB = [int]$Matches[2]; $CropL = [int]$Matches[3]; $CropR = [int]$Matches[4]
    }
}

# collect the files: arguments + folder contents
# "path|Name" = your name for that file (on the tab, in the image and on slow.pics)
# "path|Name|+24" or "path||-12" = frame offset: +N skips the first N frames of the file,
# -N prepends N black frames (pushes it back)
# "path|Name @46000=46120 @90000=90310|-12" = for a release with other cuts: from frame 46000 on, show the
# picture seen at 46120 in its tab, and so on; read without the others or with those before it applied
$Labels = @{}
$Offsets = @{}
$Moves = @{}
$files = @()
foreach ($i0 in $InputFiles) {
    $i = $i0
    $lab = ''
    # '|' cannot appear in a Windows path, so "path|Name" is safe
    if ($i0 -match '^(.+?)\s*\|\s*(.+)$') { $i = $Matches[1].Trim(); $lab = $Matches[2].Trim() }
    if (Test-Path -LiteralPath $i -PathType Container) {
        $files += Get-ChildItem -LiteralPath $i -File | Where-Object { $_.Extension -match '^\.(mkv|mp4|m2ts|ts|mov|webm)$' } | ForEach-Object { $_.FullName }
    } elseif (Test-Path -LiteralPath $i) {
        $rp = (Resolve-Path -LiteralPath $i).Path
        $files += $rp
        if ($lab -match '^(.*?)\s*\|\s*([+-]?\d+)$') { $lab = $Matches[1].Trim(); $Offsets[$rp.ToLowerInvariant()] = [int]$Matches[2] }
        elseif ($lab -match '^[+-]\d+$') { $Offsets[$rp.ToLowerInvariant()] = [int]$lab; $lab = '' }
        if ($lab -match '^(.*?)((?:\s*@\d+=\d+)+)$') {
            $lab = $Matches[1].Trim()
            $Moves[$rp.ToLowerInvariant()] = @([regex]::Matches($Matches[2], '@(\d+)=(\d+)') | ForEach-Object { '({0}, {1})' -f $_.Groups[1].Value, $_.Groups[2].Value })
        }
        if ($lab) { $Labels[$rp.ToLowerInvariant()] = $lab }
    } else {
        Write-Host "does not exist: $i" -ForegroundColor Yellow
    }
}
$files = $files | Select-Object -Unique
if ($files.Count -lt 2) {
    Write-Host "I need at least two files. Drop them onto the .bat, or pass them as arguments." -ForegroundColor Yellow
    Write-Host "If VSView gives a colorspace error, run again with -NoLabels (no labels)." -ForegroundColor DarkGray
    if ($KeepOpen) { Read-Host "Enter" }
    exit 1
}

$info = @($files | ForEach-Object { Probe $_ })

# crop suggested from geometry: 3840x2160 with 42/42 bars vs a 1920x1038 encode gives 42,42,0,0.
# It is asked even when files are dropped onto the .bat, not only in interactive mode.
if (-not $Crop -and $info.Count -ge 2) {
    $big = $info | Sort-Object -Property H -Descending | Select-Object -First 1
    $small = $info | Sort-Object -Property H | Select-Object -First 1
    $sug = ''
    if ($big.H -gt $small.H -and $small.W -gt 0 -and $small.H -gt 0) {
        $need = [double]$big.H - [double]$small.H * ([double]$big.W / [double]$small.W)
        if ($need -gt 0.5) {
            $per = [int]([math]::Round($need / 4) * 2)
            if ($per -gt 0) { $sug = "{0},{0},0,0" -f $per }
        }
    }
    $hint = if ($sug) { $sug } else { 'none' }
    $c = Read-Host ("Crop top,bottom,left,right [Enter = $hint, 0 = none]")
    if ($c) { if ($c.Trim() -ne '0') { $Crop = $c.Trim() } } elseif ($sug) { $Crop = $sug }
    if ($Crop -match '^\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*$') {
        $CropT = [int]$Matches[1]; $CropB = [int]$Matches[2]; $CropL = [int]$Matches[3]; $CropR = [int]$Matches[4]
    }
}

# reference = the file with the largest image (uncropped source). Crop is applied only to files with
# the SAME format as it (same W/H ratio: the remux, a 1080p BluRay next to UHD). An already cropped encode
# has a different ratio (1800x1080 = 1.667 vs 1920x1080 = 1.778) and is not cropped again: before, only
# the height was tested, so with left/right crop the 1800x1080 encodes were cropped again and squashed.
# With -CropFirst the reference is the first file: an already cropped 2160p release (3840x1744) next to a
# 1920x1080 source is the largest image, but the crop does not belong to it.
$ref = $info | Sort-Object -Property @{ Expression = { [double]$_.W * $_.H } } -Descending | Select-Object -First 1
if ($CropFirst) { $ref = $info[0] }
$maxW = [int]$ref.W; $maxH = [int]$ref.H
$hasCrop = [bool]($CropL -or $CropR -or $CropT -or $CropB)
function SameFmt($e) { return ([math]::Abs($e.W / [double]$e.H - $maxW / [double]$maxH) -lt 0.01) }
function ActiveW($e) { if ($hasCrop -and (SameFmt $e)) { return $e.W - ($CropL + $CropR) * $e.H / [double]$maxH } return [double]$e.W }
function ActiveH($e) { if ($hasCrop -and (SameFmt $e)) { return $e.H - ($CropT + $CropB) * $e.H / [double]$maxH } return [double]$e.H }
$minW = ($info | ForEach-Object { ActiveW $_ } | Measure-Object -Minimum).Minimum
# uniform fps: all clips get the first file's fps so Interleave does not refuse
$fpsN = 24000; $fpsD = 1001
if ($info[0].Fps -match '^(\d+)/(\d+)$') { $fpsN = [int]$Matches[1]; $fpsD = [int]$Matches[2] }
if ($Width -gt 0) { $minW = $Width }
$targetW = [int]([math]::Floor($minW / 2) * 2)   # the smallest active image, without extra scaling
$firstActiveW = ActiveW $info[0]
$firstActiveH = ActiveH $info[0]
$targetH = [int]([math]::Round(($firstActiveH * $targetW / $firstActiveW) / 2) * 2)

if (-not $OutDir) { $OutDir = Split-Path -Parent $files[$files.Count - 1] }
$vpy = Join-Path $OutDir 'compare.vpy'

# unaligned files (sample vs full file): frame N is not the same moment
$durs = @($info | ForEach-Object { $_.Dur } | Where-Object { $_ -gt 0 })
if ($durs.Count -ge 2) {
    $dMin = ($durs | Measure-Object -Minimum).Minimum
    $dMax = ($durs | Measure-Object -Maximum).Maximum
    if ($dMin -gt 0 -and ($dMax / $dMin) -gt 1.05) {
        Write-Host ""
        Write-Host "  WARNING: the files do not have the same duration ($([math]::Round($dMin,1))s vs $([math]::Round($dMax,1))s)." -ForegroundColor Yellow
        Write-Host "  Frame N is NOT the same moment. If one is a sample (SelectRangeEvery), use compare_all.vpy" -ForegroundColor Yellow
        Write-Host "  generated by 07-crf-tests, not this comparison." -ForegroundColor Yellow
        Write-Host ""
    }
}

$i = 0
foreach ($e in $info) {
    Write-Host ("{0}. {1}x{2}  {3}" -f ($i+1), $e.W, $e.H, (Split-Path -Leaf $e.Path)) -ForegroundColor Cyan
    $i++
}

# FFMS2 is the primary indexer. It only scans the source instead of decoding every frame,
# so full BDMV files index much faster and with very little CPU. VSView waits only 10 s
# for the script and breaks if the index is built during loading ("Use of invalidated VideoNode").
# A file whose FFMS2 index fails or disagrees with the probed duration falls back to BestSource.
$VSPY = $PythonExe
$UseBestSource = @{}
if ((Test-Path -LiteralPath $VSPY) -and (Test-Path -LiteralPath $FFMS2) -and (Test-Path -LiteralPath $FFMSINDEX)) {
    $pre = Join-Path $env:TEMP ("enkode-ffms2-preindex-{0}.py" -f $PID)
    $preCode = @'
import sys
import vapoursynth as vs

core = vs.core
try:
    core.std.LoadPlugin(sys.argv[3], altsearchpath=True)
    clip = core.ffms2.Source(sys.argv[1], threads=4, cachefile=sys.argv[2])
    print("FRAMES\t%d" % clip.num_frames)
except Exception as exc:
    print("ERROR\t%s" % str(exc).replace("\t", " ").replace("\r", " ").replace("\n", " "))
'@
    [IO.File]::WriteAllText($pre, $preCode, (New-Object System.Text.UTF8Encoding($false)))
    try {
        foreach ($e in $info) {
            if ($e.Path -match '(?i)\.vpy$') { continue }
            $key = ([string]$e.Path).ToLowerInvariant()
            $leaf = Split-Path -Leaf $e.Path
            $ffi = $e.Path + '.ffindex'
            if ((Test-Path -LiteralPath $ffi) -and ((Get-Item -LiteralPath $ffi).LastWriteTime -lt (Get-Item -LiteralPath $e.Path).LastWriteTime)) {
                Remove-Item -LiteralPath $ffi -Force -ErrorAction SilentlyContinue
            }
            $exp = 0
            if ($e.Fps -match '^(\d+)/(\d+)$' -and $e.Dur -gt 0) {
                $exp = [int]($e.Dur * [double]$Matches[1] / [double]$Matches[2])
            }
            $valid = $false
            for ($attempt = 1; $attempt -le 2 -and -not $valid; $attempt++) {
                if (-not (Test-Path -LiteralPath $ffi)) {
                    Write-Host ("  indexing with FFMS2 (may take a while): {0}" -f $leaf) -ForegroundColor Yellow
                    $eapPrev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
                    try { & $FFMSINDEX -f $e.Path $ffi } finally { $ErrorActionPreference = $eapPrev }
                }
                $eapPrev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
                try { $out = & $VSPY $pre $e.Path $ffi $FFMS2 2>$null | Select-Object -Last 1 } finally { $ErrorActionPreference = $eapPrev }
                $got = 0
                if ([string]$out -match '^FRAMES\s+(\d+)') { $got = [int]$Matches[1] }
                if ($got -le 0) {
                    Write-Host ("  FFMS2 could not index {0}: {1}" -f $leaf, ([string]$out).Trim()) -ForegroundColor Yellow
                    Remove-Item -LiteralPath $ffi -Force -ErrorAction SilentlyContinue
                } elseif ($exp -le 0 -or [math]::Abs($got - $exp) -le ($exp * 0.01)) {
                    $valid = $true
                    Write-Host ("  FFMS2 index ok: {0} frames" -f $got) -ForegroundColor DarkGray
                } else {
                    Write-Host ("  FFMS2 index mismatch ({0} frames vs {1} expected) - rebuilding" -f $got, $exp) -ForegroundColor Yellow
                    Remove-Item -LiteralPath $ffi -Force -ErrorAction SilentlyContinue
                }
            }
            if (-not $valid) {
                $UseBestSource[$key] = $true
                Write-Host ("  using BestSource fallback: {0}" -f $leaf) -ForegroundColor Yellow
            }
        }
    } finally {
        Remove-Item -LiteralPath $pre -Force -ErrorAction SilentlyContinue
    }
} else {
    if (-not (Test-Path -LiteralPath $FFMS2) -or -not (Test-Path -LiteralPath $FFMSINDEX)) {
        Write-Host "  FFMS2 is not installed; using BestSource." -ForegroundColor Yellow
    }
    foreach ($e in $info) {
        if ($e.Path -notmatch '(?i)\.vpy$') { $UseBestSource[([string]$e.Path).ToLowerInvariant()] = $true }
    }
}

# BestSource fallback: indexing decodes the whole source, so keep it in the background
# at Idle CPU and very low I/O priority with a few decoder threads.
$needBs = @($info | Where-Object { $_.Path -notmatch '(?i)\.vpy$' -and $UseBestSource[([string]$_.Path).ToLowerInvariant()] })
if ($needBs.Count -gt 0 -and (Test-Path -LiteralPath $VSPY) -and (Test-Path -LiteralPath $BESTSOURCE)) {
    $pre = Join-Path $env:TEMP ("enkode-bestsource-preindex-{0}.py" -f $PID)
    $preCode = @'
import ctypes
import sys
import vapoursynth as vs

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
kernel32.GetCurrentProcess.restype = ctypes.c_void_p
process = kernel32.GetCurrentProcess()
kernel32.SetPriorityClass(ctypes.c_void_p(process), 0x40)  # IDLE_PRIORITY_CLASS
io_priority = ctypes.c_ulong(0)  # very low I/O priority
ctypes.WinDLL("ntdll").NtSetInformationProcess(
    ctypes.c_void_p(process), 33, ctypes.byref(io_priority), ctypes.sizeof(io_priority)
)

core = vs.core
if not hasattr(core, "bs"):
    core.std.LoadPlugin(sys.argv[2], altsearchpath=True)
clip = core.bs.VideoSource(sys.argv[1], threads=4, showprogress=False)
print("FRAMES\t%d" % clip.num_frames)
'@
    [IO.File]::WriteAllText($pre, $preCode, (New-Object System.Text.UTF8Encoding($false)))
    try {
        foreach ($e in $needBs) {
            Write-Host ("  preparing BestSource index (may take a while): {0}" -f (Split-Path -Leaf $e.Path)) -ForegroundColor Yellow
            $eapPrev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
            try { $out = & $VSPY $pre $e.Path $BESTSOURCE | Select-Object -Last 1 } finally { $ErrorActionPreference = $eapPrev }
            if ([string]$out -match 'FRAMES\s+(\d+)') {
                Write-Host ("  index ok: {0} frames" -f $Matches[1]) -ForegroundColor DarkGray
            } else {
                Write-Host ("  index warning: {0}" -f ([string]$out).Trim()) -ForegroundColor Yellow
            }
        }
    } finally {
        Remove-Item -LiteralPath $pre -Force -ErrorAction SilentlyContinue
    }
}

# names for the tabs and burned-in labels
$names = @()
foreach ($e in $info) {
    $own = $Labels[([string]$e.Path).ToLowerInvariant()]
    $nm = if ($own) { $own } else { ShortName $e.Path }
    $names += ($nm -replace '[{}]', '')
}

$sb = New-Object System.Text.StringBuilder
[void]$sb.AppendLine('import vapoursynth as vs')
[void]$sb.AppendLine('core = vs.core')
$needFFMS = @($info | Where-Object { $_.Path -notmatch '(?i)\.vpy$' -and -not $UseBestSource[([string]$_.Path).ToLowerInvariant()] }).Count -gt 0
if ($needFFMS -and (Test-Path -LiteralPath $FFMS2)) {
    [void]$sb.AppendLine('if not hasattr(core, "ffms2"):')
    [void]$sb.AppendLine(('    core.std.LoadPlugin(r"{0}", altsearchpath=True)' -f $FFMS2))
}
if (Test-Path -LiteralPath $BESTSOURCE) {
    [void]$sb.AppendLine('if not hasattr(core, "bs"):')
    [void]$sb.AppendLine(('    core.std.LoadPlugin(r"{0}", altsearchpath=True)' -f $BESTSOURCE))
}
[void]$sb.AppendLine('')
[void]$sb.AppendLine('def _hdr(c):')
[void]$sb.AppendLine('    try:')
[void]$sb.AppendLine('        return int(c.get_frame(0).props.get("_Transfer", 2)) == 16')
[void]$sb.AppendLine('    except Exception:')
[void]$sb.AppendLine('        return False')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('def _fix(c, hdr):')
[void]$sb.AppendLine('    pr = (9, 16, 9) if hdr else (1, 1, 1)')
[void]$sb.AppendLine('    c = core.std.SetFrameProp(c, prop="_Matrix", intval=pr[0])')
[void]$sb.AppendLine('    c = core.std.SetFrameProp(c, prop="_Transfer", intval=pr[1])')
[void]$sb.AppendLine('    c = core.std.SetFrameProp(c, prop="_Primaries", intval=pr[2])')
[void]$sb.AppendLine('    c = core.std.SetFrameProp(c, prop="_ChromaLocation", intval=0)')
[void]$sb.AppendLine('    return c')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('')
$labelPy = @'
try:
    import ctypes as _ct
    import numpy as _np
    from PIL import Image as _Img, ImageDraw as _ImgD, ImageFont as _ImgF
except Exception:
    _np = None


def _label(c, name, hdr):
    m = "2020ncl" if hdr else "709"
    c = _fix(c, hdr)
    if _np is None:
        try:
            return _fix(core.text.Text(c, name, alignment=7, scale=max(1, min(3, round(c.height / 480)))), hdr)
        except Exception:
            return c
    total = c.num_frames
    rgb = core.resize.Bicubic(c, format=vs.RGB24, matrix_in_s=m)
    size = max(16, round(c.height / _L["size"]))
    small = max(12, round(size * _L["small"]))
    pad = round(size * _L["pad"])
    stroke = max(1, round(size / _L["stroke"]))
    try:
        fnt = _ImgF.truetype(_L["font"], size)
        fnt_s = _ImgF.truetype(_L["font_s"], small)
    except OSError:
        fnt = _ImgF.load_default()
        fnt_s = fnt

    def draw(n, f):
        out = f.copy()
        planes = []
        for pl in range(3):
            ptr = out.get_write_ptr(pl)
            stride = out.get_stride(pl)
            buf = _np.ctypeslib.as_array(_ct.cast(ptr, _ct.POINTER(_ct.c_uint8)), shape=(stride * out.height,))
            planes.append(buf.reshape(out.height, stride)[:, :out.width])
        img = _Img.fromarray(_np.dstack(planes))
        d = _ImgD.Draw(img)
        d.text((pad, pad), name, font=fnt, fill=_L["color"], stroke_width=stroke, stroke_fill=(0, 0, 0))
        pt = f.props.get("_PictType", "?")
        if isinstance(pt, bytes):
            pt = pt.decode("ascii", "replace")
        y = pad + size + round(size * _L["gap"])
        for line in (("Frame %d of %d" % (n, total), "Picture type: %s" % pt) if _L["info"] else ()):
            d.text((pad, y), line, font=fnt_s, fill=_L["color_s"], stroke_width=max(1, stroke - 1), stroke_fill=(0, 0, 0))
            y += round(small * _L["line"])
        arr = _np.asarray(img)
        for i in range(3):
            planes[i][:, :] = arr[:, :, i]
        return out

    rgb = core.std.ModifyFrame(rgb, rgb, draw)
    out = core.resize.Bicubic(rgb, format=vs.YUV420P10, matrix_s=m)
    return _fix(out, hdr)
'@
$inv = [Globalization.CultureInfo]::InvariantCulture
[void]$sb.AppendLine([string]::Format($inv, '_L = dict(font=r"{0}", font_s=r"{1}", size={2}, small={3}, pad={4}, gap={5}, line={6}, stroke={7}, color=({8}), color_s=({9}), info={10})',
    $LabelFont, $LabelFontSmall, [double]$LabelSize, [double]$LabelSmall, [double]$LabelPad, [double]$LabelGap, [double]$LabelLineGap, [double]$LabelStroke, $LabelColor, $LabelSmallColor, $(if ($LabelShowInfo) { 'True' } else { 'False' })))
[void]$sb.AppendLine($labelPy)
[void]$sb.AppendLine('')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('def _out(c, idx, name):')
[void]$sb.AppendLine('    # named tab in VSView; vspipe has no vsview module, so fall back')
[void]$sb.AppendLine('    try:')
[void]$sb.AppendLine('        from vsview import set_output as _so')
[void]$sb.AppendLine('    except Exception:')
[void]$sb.AppendLine('        c.set_output(idx)')
[void]$sb.AppendLine('        return')
[void]$sb.AppendLine('    try:')
[void]$sb.AppendLine('        _so(c, idx, name)')
[void]$sb.AppendLine('    except Exception:')
[void]$sb.AppendLine('        c.set_output(idx)')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('def _closest(c, ref, frame, guesses):')
[void]$sb.AppendLine('    # The frame of c that looks like frame `frame` of ref. The guesses can be far off, so the tool that writes')
[void]$sb.AppendLine('    # this script runs it once with ENKODE_SYNC_SEARCH, which searches wide and keeps the result next to the')
[void]$sb.AppendLine('    # script. VSView waits only a few seconds: there, a point that was not searched yet gets a short look.')
[void]$sb.AppendLine('    try:')
[void]$sb.AppendLine('        import json')
[void]$sb.AppendLine('        import os')
[void]$sb.AppendLine('        import numpy as np')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('        reach = int(os.environ.get("ENKODE_SYNC_SEARCH") or 0)')
[void]$sb.AppendLine('        kept, store = {}, os.path.join(os.path.dirname(os.path.abspath(__file__)), "compare_sync.json")')
[void]$sb.AppendLine('        key = "2: %s %s %s %s %s" % (c.num_frames, ref.num_frames, c.height, frame, guesses)')
[void]$sb.AppendLine('        try:')
[void]$sb.AppendLine('            with open(store, encoding="utf-8") as f:')
[void]$sb.AppendLine('                kept = json.load(f)')
[void]$sb.AppendLine('            if key in kept:')
[void]$sb.AppendLine('                return int(kept[key])')
[void]$sb.AppendLine('        except (OSError, ValueError, TypeError):')
[void]$sb.AppendLine('            kept = {}')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('        def pictures(clip, first, last):')
[void]$sb.AppendLine('            small = core.resize.Bilinear(clip[first:last + 1], 160, 72, format=vs.GRAYS)')
[void]$sb.AppendLine('            for n, f in enumerate(small.frames(close=True), first):')
[void]$sb.AppendLine('                a = np.array(f[0], dtype=np.float64).ravel()')
[void]$sb.AppendLine('                a -= a.mean()')
[void]$sb.AppendLine('                yield n, a / (np.linalg.norm(a) + 1e-9)')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('        want = next(pictures(ref, frame, frame))[1]')
[void]$sb.AppendLine('        score, best, good = {}, guesses[0], False')
[void]$sb.AppendLine('        for width in (6, 30, 120, 500, 1500):')
[void]$sb.AppendLine('            if width > 6 and width > reach:')
[void]$sb.AppendLine('                break')
[void]$sb.AppendLine('            todo = sorted({w for g in guesses for w in range(g - width, g + width + 1)')
[void]$sb.AppendLine('                           if 0 <= w < c.num_frames and w not in score})')
[void]$sb.AppendLine('            i = 0')
[void]$sb.AppendLine('            while i < len(todo):')
[void]$sb.AppendLine('                j = i')
[void]$sb.AppendLine('                while j + 1 < len(todo) and todo[j + 1] == todo[j] + 1:')
[void]$sb.AppendLine('                    j += 1')
[void]$sb.AppendLine('                for w, a in pictures(c, todo[i], todo[j]):')
[void]$sb.AppendLine('                    score[w] = float(want @ a)')
[void]$sb.AppendLine('                i = j + 1')
[void]$sb.AppendLine('            if not score:')
[void]$sb.AppendLine('                continue')
[void]$sb.AppendLine('            best = max(score, key=score.get)')
[void]$sb.AppendLine('            # a match at the edge of what was read may go on outside it')
[void]$sb.AppendLine('            good = score[best] > 0.97 and all(w in score for w in (best - 1, best + 1) if 0 <= w < c.num_frames)')
[void]$sb.AppendLine('            if good:')
[void]$sb.AppendLine('                break')
[void]$sb.AppendLine('        if reach and not good:')
[void]$sb.AppendLine('            print("  sync point %d: no matching picture found nearby (best %.2f)" % (frame, score.get(best, 0)), flush=True)')
[void]$sb.AppendLine('        if good or reach:')
[void]$sb.AppendLine('            kept[key] = best')
[void]$sb.AppendLine('            with open(store, "w", encoding="utf-8") as f:')
[void]$sb.AppendLine('                json.dump(dict(list(kept.items())[-300:]), f, indent=1)')
[void]$sb.AppendLine('        return best')
[void]$sb.AppendLine('    except Exception:')
[void]$sb.AppendLine('        return guesses[0]')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('def _follow(c, ref, offset, moves, speed):')
[void]$sb.AppendLine('    # frame n of the source -> frame of this file. Each move (frame, seen): from that frame on, start at the')
[void]$sb.AppendLine('    # picture seen at "seen" in this tab. It may have been read without the other moves or with those before')
[void]$sb.AppendLine('    # it applied: the pictures tell which.')
[void]$sb.AppendLine('    parts = [(0, offset)]')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('    def at(n, among):')
[void]$sb.AppendLine('        start, first = max((p for p in among if p[0] <= n), default=among[0])')
[void]$sb.AppendLine('        return first + int((n - start) * speed + 1e-6)')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('    for frame, seen in moves:')
[void]$sb.AppendLine('        first = _closest(c, ref, frame, [at(seen, parts[:1]), at(seen, parts), at(frame, parts)])')
[void]$sb.AppendLine('        parts[1:] = [p for p in parts[1:] if p[0] != frame] + [(frame, first)]')
[void]$sb.AppendLine('    black = core.std.BlankClip(c, length=1)')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('    def pick(n):')
[void]$sb.AppendLine('        w = at(n, parts)')
[void]$sb.AppendLine('        return c[w] if 0 <= w < c.num_frames else black')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('    return core.std.FrameEval(core.std.BlankClip(c, length=ref.num_frames), pick)')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('')
[void]$sb.AppendLine('clips = []')
for ($k = 0; $k -lt $info.Count; $k++) {
    $e = $info[$k]
    if ($e.Path -match '(?i)\.vpy$') {
        # the script runs once; its final clip is variable c (as in bake.vpy) or output 0
        [void]$sb.AppendLine('import runpy as _rp')
        [void]$sb.AppendLine(('_g{0} = _rp.run_path(r"{1}")' -f $k, $e.Path))
        [void]$sb.AppendLine(('c{0} = _g{0}["c"] if "c" in _g{0} else vs.get_output(0)' -f $k))
        [void]$sb.AppendLine(('c{0} = c{0}[0] if isinstance(c{0}, tuple) else c{0}' -f $k))
    } else {
        $useBs = [bool]$UseBestSource[([string]$e.Path).ToLowerInvariant()]
        if ($useBs) {
            [void]$sb.AppendLine(('c{0} = core.bs.VideoSource(r"{1}")' -f $k, $e.Path))
        } else {
            [void]$sb.AppendLine(('c{0} = core.ffms2.Source(r"{1}", threads=4, cachefile=r"{1}.ffindex")' -f $k, $e.Path))
        }
    }
    # crop only uncropped files: the large source and any file with the same format (e.g. BluRay 1080p
    # next to the UHD remux: the crop scales, 42 at 2160 = 21 at 1080). An already cropped encode is not touched.
    $sameFmt = SameFmt $e
    if ($hasCrop -and $sameFmt) {
        $sc = $e.H / [double]$maxH
        $cl = $CropL * $sc; $cr = $CropR * $sc; $ct = $CropT * $sc; $cb = $CropB * $sc
        $inv = [Globalization.CultureInfo]::InvariantCulture
        [void]$sb.AppendLine([string]::Format($inv, 'c{0} = core.resize.Spline36(c{0}, {1}, {2}, format=vs.YUV420P10, src_left={3}, src_top={4}, src_width={5}, src_height={6})',
            $k, $targetW, $targetH, $cl, $ct, ($e.W - $cl - $cr), ($e.H - $ct - $cb)))
    } elseif ($e.W -eq $targetW -and $e.H -ne $targetH -and [math]::Abs($e.H - $targetH) -le 16) {
        # encode cropped slightly differently (e.g. 1036 vs 1038): no scaling, only margins added/cropped
        # equal top and bottom, otherwise the image is squeezed by 1-2 pixels and looks shifted vs the source
        $dy = ($e.H - $targetH) / 2.0
        [void]$sb.AppendLine([string]::Format([Globalization.CultureInfo]::InvariantCulture,
            'c{0} = core.resize.Spline36(c{0}, {1}, {2}, format=vs.YUV420P10, src_top={3}, src_height={2})', $k, $targetW, $targetH, $dy))
        Write-Host ("  {0}: {1}x{2}, placed on {3}x{4} without scaling (margins {5:+0.#;-0.#} px top/bottom)" -f (Split-Path -Leaf $e.Path), $e.W, $e.H, $targetW, $targetH, (-$dy)) -ForegroundColor DarkGray
    } else {
        [void]$sb.AppendLine(('c{0} = core.resize.Spline36(c{0}, {1}, {2}, format=vs.YUV420P10)' -f $k, $targetW, $targetH))
    }
    [void]$sb.AppendLine(('c{0} = core.std.AssumeFPS(c{0}, fpsnum={1}, fpsden={2})' -f $k, $fpsN, $fpsD))
    # Before offsets: a pad with BlankClip has no _Transfer, so frame 0 would look SDR.
    [void]$sb.AppendLine(('_h{0} = _hdr(c{0})' -f $k))
    $off = [int]$Offsets[([string]$e.Path).ToLowerInvariant()]
    $mv = @($Moves[([string]$e.Path).ToLowerInvariant()] | Where-Object { $_ })
    $speed = Speed $e $info[0]
    if ($k -gt 0 -and ($mv.Count -or $speed -ne 1.0)) {
        [void]$sb.AppendLine([string]::Format([Globalization.CultureInfo]::InvariantCulture,
            'c{0} = _follow(c{0}, c0, {1}, [{2}], {3:0.########})', $k, $off, ($mv -join ', '), $speed))
    }
    elseif ($off -gt 0) { [void]$sb.AppendLine(('c{0} = c{0}[{1}:]' -f $k, $off)) }
    elseif ($off -lt 0) { [void]$sb.AppendLine(('c{0} = core.std.BlankClip(c{0}, length={1}) + c{0}' -f $k, (-$off))) }
    # labels require the same chroma position on all clips
    [void]$sb.AppendLine(('c{0} = core.std.SetFrameProp(c{0}, prop="_ChromaLocation", intval=0)' -f $k))
    [void]$sb.AppendLine(('clips.append(c{0})' -f $k))
}
[void]$sb.AppendLine('')
[void]$sb.AppendLine(('if not hasattr(core, "placebo"): core.std.LoadPlugin(r"{0}")' -f $PLACEBO))
[void]$sb.AppendLine('_hs = [' + ((0..($info.Count - 1) | ForEach-Object { "_h$_" }) -join ', ') + ']')
[void]$sb.AppendLine('_ref = next((c for c, h in zip(clips, _hs) if h), None)   # HDR source: luminance is measured on it')
[void]$sb.AppendLine('def _tm(c):')
[void]$sb.AppendLine('    # HDR10 -> SDR: awf.DynamicTonemap(src) and awf.DynamicTonemap(enc, reference=src),')
[void]$sb.AppendLine('    # default settings (libplacebo with peak detection on each clip)')
[void]$sb.AppendLine('    try:')
[void]$sb.AppendLine('        import awsmfunc as awf')
[void]$sb.AppendLine('        from awsmfunc.types.placebo import PlaceboTonemapOpts')
[void]$sb.AppendLine('        t = awf.DynamicTonemap(c) if c is _ref else awf.DynamicTonemap(c, reference=_ref)')
[void]$sb.AppendLine('    except Exception:')
[void]$sb.AppendLine('        r = core.resize.Spline36(c, format=vs.RGB48)')
[void]$sb.AppendLine('        t = core.placebo.Tonemap(r, src_csp=1, dst_csp=0, dst_max=203, dynamic_peak_detection=1, gamut_mapping=1)')
[void]$sb.AppendLine('    t = core.resize.Spline36(t, format=vs.YUV420P10, matrix_s="709")')
[void]$sb.AppendLine('    return core.std.SetFrameProps(t, _Matrix=1, _Transfer=1, _Primaries=1)')
[void]$sb.AppendLine(('_tmall = {0}' -f $(if ($Tonemap) { 'True' } else { 'False' })))
[void]$sb.AppendLine('_tmd = [bool(h and (_tmall or not all(_hs))) for h in _hs]')
[void]$sb.AppendLine('clips = [_tm(c) if t else c for c, t in zip(clips, _tmd)]')
[void]$sb.AppendLine('_sfx = [" (tonemapped)" if t else "" for t in _tmd]')
[void]$sb.AppendLine('_h = any(h and not t for h, t in zip(_hs, _tmd))')
if (-not $NoLabels) {
    for ($k = 0; $k -lt $info.Count; $k++) {
        $lb = ($names[$k] -replace '"', '')
        [void]$sb.AppendLine(('clips[{0}] = _label(clips[{0}], r"{1}" + _sfx[{0}], _h)' -f $k, $lb))
    }
}
[void]$sb.AppendLine('clips = [_fix(c, _h) for c in clips]')
[void]$sb.AppendLine('n = min([c.num_frames for c in clips])')
[void]$sb.AppendLine('clips = [c[:n] for c in clips]')
[void]$sb.AppendLine('')
if ($NoInterleave) { $base = 0 } else { $base = 1 }
if (-not $NoInterleave) {
    [void]$sb.AppendLine('_out(core.std.Interleave(clips), 0, "COMPARE")')
}
for ($k = 0; $k -lt $info.Count; $k++) {
    $nm = ($names[$k] -replace '\\', '\\').Replace('"', '\"')
    [void]$sb.AppendLine(('_out(clips[{0}], {1}, "{2}" + _sfx[{0}])' -f $k, ($k + $base), $nm))
}
[IO.File]::WriteAllText($vpy, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
if ($Moves.Count) {
    Write-Host "Looking for the sync points in the pictures (new ones can take a while)..."
    $eapPrev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $env:ENKODE_SYNC_SEARCH = '1500'
    try { & $PythonExe -c 'import runpy, sys; runpy.run_path(sys.argv[1])' $vpy 2>$null | Out-Host }
    finally { $env:ENKODE_SYNC_SEARCH = $null; $ErrorActionPreference = $eapPrev }
}

Write-Host ""
Write-Host ("Final geometry: {0}x{1}" -f $targetW, $targetH)
Write-Host ("Script: {0}" -f $vpy) -ForegroundColor Green
Write-Host "Tabs in VSView:" -ForegroundColor Green
if ($Tonemap) { Write-Host "  (HDR shown tonemapped in SDR: DynamicTonemap; film compare --no-tonemap = raw HDR)" -ForegroundColor DarkGray }
if (-not $NoInterleave) { Write-Host "  0  COMPARE   (one frame from each: the file changes at each frame step)" }
for ($k = 0; $k -lt $names.Count; $k++) {
    Write-Host ("  {0}  {1}" -f ($k + $base), $names[$k])
}
Write-Host ""
Write-Host ("Open: vsview `"{0}`"" -f $vpy)
$opened = $false
$o = 'y'
if ($Interactive) { $o = Read-Host "Open VSView now? (Enter = yes, n = no)" }
if ((-not $NoOpen) -and ($o -notmatch '^[nN]')) {
    try {
        $vs = Get-Command vsview -ErrorAction Stop | Select-Object -First 1 -ExpandProperty Source
        Start-Process -FilePath $vs -ArgumentList ('--file-log', ('"' + $vpy + '"'))
        $opened = $true
        Write-Host "VSView started." -ForegroundColor Green
    } catch {
        Write-Host ("  could not start vsview: {0}" -f $_.Exception.Message) -ForegroundColor Yellow
        Write-Host ("  run manually: vsview `"{0}`"" -f $vpy) -ForegroundColor Yellow
    }
}
if ($KeepOpen) { Read-Host "Enter" }
