param(
    [Parameter(Mandatory = $true)][string]$File,
    [string]$Group = '',
    [switch]$Quiet,
    [switch]$NoPrompt,
    [string]$WorkRoot = ''
)
# Verifies the final release before upload: name vs stream, audio,
# subtitles, HDR/DV, and what x265 wrote to the log.
#
#   powershell -File 08-verify.ps1 -File "C:\...\release.mkv"
#
# A row goes into <WorkRoot>\_releases.csv only for a film folder directly under WorkRoot
# (default: work_dir from tool_paths.json, else _work next to the tools folder), never for test folders.
#
# Exits with code 0 if there are no errors, 1 if something needs fixing.
$ErrorActionPreference = 'Stop'

$toolsDir = Split-Path $PSScriptRoot -Parent
$ffmpegBin = ''
$mkvBin = 'C:\Program Files\MKVToolNix'
$toolPaths = Join-Path $PSScriptRoot '..\tool_paths.json'
if (Test-Path -LiteralPath $toolPaths) {
    try {
        $tp = Get-Content -Raw -LiteralPath $toolPaths | ConvertFrom-Json
        if ($tp.tools_dir) { $toolsDir = [string]$tp.tools_dir }
        if ($tp.ffmpeg_bin) { $ffmpegBin = [string]$tp.ffmpeg_bin }
        if ($tp.mkvtoolnix_bin) { $mkvBin = [string]$tp.mkvtoolnix_bin }
        if (-not $WorkRoot -and $tp.work_dir) { $WorkRoot = [string]$tp.work_dir }
    } catch { }
}
if (-not $WorkRoot) { $WorkRoot = Join-Path (Split-Path $toolsDir -Parent) '_work' }
if (-not $ffmpegBin) { $ffmpegBin = Join-Path $toolsDir 'audio' }
# release groups and their tier: groups.json in the tools folder, like engine/config.py
$groups = [ordered]@{}
try {
    $own = Get-Content -Raw -LiteralPath (Join-Path $toolsDir 'groups.json') | ConvertFrom-Json
    foreach ($p in $own.PSObject.Properties) { if ('compact', 'transparent', 'any' -contains $p.Value) { $groups[$p.Name] = [string]$p.Value } }
} catch { }
if (-not $groups.Count) { $groups['Small'] = 'compact'; $groups['Clear'] = 'transparent' }
$groupRe = ($groups.Keys | ForEach-Object { [regex]::Escape($_) }) -join '|'
$groupText = ($groups.Keys | ForEach-Object { "-$_" }) -join ' / '
$ffprobe = Join-Path $ffmpegBin 'ffprobe.exe'
if (-not (Test-Path -LiteralPath $ffprobe)) { $ffprobe = 'ffprobe' }
$mkvmergeJ = Join-Path $mkvBin 'mkvmerge.exe'
if (-not (Test-Path -LiteralPath $mkvmergeJ)) { $mkvmergeJ = 'mkvmerge' }
if (-not (Test-Path $File)) { Write-Host "File not found: $File" -ForegroundColor Red; exit 1 }
$File = (Resolve-Path $File).Path
$name = [IO.Path]::GetFileName($File)
$base = [IO.Path]::GetFileNameWithoutExtension($File)

$fail = 0
$warn = 0
function Ok($t) { Write-Host ("  OK    " + $t) -ForegroundColor Green }
function Bad($t) { Write-Host ("  ERROR " + $t) -ForegroundColor Red; $script:fail++ }
function Warn($t) { Write-Host ("  WARNING " + $t) -ForegroundColor Yellow; $script:warn++ }

Write-Host ""
Write-Host "=== $name" -ForegroundColor Cyan

# ---------- video ----------
$vjson = & $ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,profile,level,width,height,pix_fmt,r_frame_rate,nb_frames:stream_tags=language,DURATION -of json $File | Out-String | ConvertFrom-Json
$v = $vjson.streams[0]
$sd = (& $ffprobe -v error -select_streams v:0 -show_entries stream_side_data -of json $File | Out-String | ConvertFrom-Json).streams[0].side_data_list
$dv = $sd | Where-Object { $_.side_data_type -like '*DOVI*' -or $_.side_data_type -like '*Dolby Vision*' } | Select-Object -First 1
$dvProfile = if ($dv) { $dv.dv_profile } else { $null }
$hasRpu = if ($dv) { [int]$dv.rpu_present_flag -eq 1 } else { $false }
$hasEl = if ($dv) { [int]$dv.el_present_flag -eq 1 } else { $false }
$fr = [double]($v.r_frame_rate -split '/')[0] / [double]($v.r_frame_rate -split '/')[1]
$dur = [double](& $ffprobe -v error -show_entries format=duration -of csv=p=0 $File)
$vdur = $dur
if ($v.tags.DURATION -and ([string]$v.tags.DURATION) -match '^(\d+):(\d+):([\d.]+)$') { $vdur = [int]$matches[1]*3600 + [int]$matches[2]*60 + [double]::Parse($matches[3], [Globalization.CultureInfo]::InvariantCulture) }
$nframes = 0
try { if ($v.nb_frames) { $nframes = [int]$v.nb_frames } else { $nframes = [int][math]::Round($vdur * $fr) } } catch { $nframes = 0 }
$lvlNum = 0.0
try { if ($v.level) { $lvlNum = [double]$v.level } } catch { $lvlNum = 0 }
$level = if ($v.codec_name -eq 'hevc') { [math]::Round($lvlNum / 30, 1) } else { [math]::Round($lvlNum / 10, 1) }

Write-Host "[video]"
Write-Host ("  {0} {1}@L{2}, {3}x{4}, {5}, {6:0.###} fps, {7} frames, {8:hh\:mm\:ss}" -f $v.codec_name, $v.profile, $level, $v.width, $v.height, $v.pix_fmt, $fr, $nframes, [timespan]::FromSeconds($vdur))
if ($dv) {
    $compat = [int]$dv.dv_bl_signal_compatibility_id
    $kind = if ($compat -eq 1) { 'DV + HDR10 compatible' } elseif ($compat -eq 4) { 'DV + HLG compatible' } else { 'DV without compatibility layer' }
    Write-Host ("  Dolby Vision profile {0}, RPU {1}, EL {2}, {3}" -f $dvProfile, $(if($hasRpu){'present'}else{'MISSING'}), $(if($hasEl){'present'}else{'absent'}), $kind)
}

# name vs stream
Write-Host "[name vs stream]"
if ($name -match '\.mkv\.mkv$') { Bad "name has a double extension (.mkv.mkv)" }
$nLow = $name.ToLower()
$codecOk = @{ 'x265' = 'hevc'; 'hevc' = 'hevc'; 'x264' = 'h264'; 'avc' = 'h264'; 'av1' = 'av1' }
$claimed = $null
foreach ($k in $codecOk.Keys) { if ($nLow -match [regex]::Escape($k)) { $claimed = $k; break } }
if (-not $claimed) { Warn "name does not state the codec" }
elseif ($codecOk[$claimed] -ne $v.codec_name) { Bad ("name says {0}, stream is {1}" -f $claimed, $v.codec_name) }
else { Ok ("codec: {0} = {1}" -f $claimed, $v.codec_name) }

$resClaim = if ($nLow -match '2160p') { 2160 } elseif ($nLow -match '1080p') { 1080 } elseif ($nLow -match '720p') { 720 } else { $null }
if (-not $resClaim) { Warn "name does not state the resolution" }
elseif (($resClaim -eq 2160 -and $v.height -lt 1600 -and $v.width -lt 3800) -or
        ($resClaim -eq 1080 -and ($v.height -gt 1200 -or ($v.height -lt 700 -and $v.width -lt 1800))) -or
        ($resClaim -eq 720 -and ($v.height -gt 800 -or ($v.height -lt 400 -and $v.width -lt 1200)))) {
    Bad ("name says {0}p, the picture is {1}x{2}" -f $resClaim, $v.width, $v.height)
}
else { Ok ("resolution: {0}p, {1}x{2}" -f $resClaim, $v.width, $v.height) }

$saysDv = $nLow -match '(^|[. _-])(dv|dovi)([. _-]|$)'
if ($saysDv -and -not $dv) { Bad "name says DV, stream has no Dolby Vision" }
if ($nLow -match 'hdr10' -and $dv -and [int]$dv.dv_bl_signal_compatibility_id -ne 1) { Warn "name says HDR10, DV is not HDR10 compatible" }
if ($dv -and -not $saysDv) { Bad "stream has Dolby Vision, name does not say DV" }
if (@('remux') | Where-Object { $nLow -match $_ }) { Bad "name says REMUX, but it is an encode" }

if ($nLow -match 'hdr') {
    try {
        $fr0 = (& $ffprobe -v error -select_streams v:0 -read_intervals '%+#3' -show_frames -show_entries frame=color_transfer,side_data_list -of json $File | Out-String | ConvertFrom-Json).frames
        if (@($fr0).Count -gt 0) {
            $kinds = @($fr0 | ForEach-Object { $_.side_data_list } | ForEach-Object { $_.side_data_type }) -join ' | '
            if ($fr0[0].color_transfer -ne 'smpte2084') { Bad ("name says HDR, the stream transfer is {0}" -f $fr0[0].color_transfer) }
            if ($nLow -match 'hdr10(\+|p)' -and $kinds -notmatch '2094-40|HDR10\+') { Bad "name says HDR10+, the stream has no HDR10+ metadata" }
        }
    } catch { Warn "could not read the HDR metadata of the first frames" }
}

# group
if ($Group) { if ($base.ToLower() -match ('-' + [regex]::Escape($Group.ToLower()) + '$')) { Ok "group: -$Group" } else { Bad "missing the -$Group tag in the name" } }
elseif ($base -notmatch "-($groupRe|nogroup)$") { Warn "no group tag at the end ($groupText / NoGroup)" }

# ---------- audio ----------
Write-Host "[audio]"
$ajson = & $ffprobe -v error -select_streams a -show_entries stream=codec_name,profile,channels,bit_rate:stream_tags=language,title:stream_disposition=default -of json $File | Out-String | ConvertFrom-Json
$aud = @($ajson.streams)
if ($aud.Count -eq 0) { Bad "no audio tracks" }
$defaults = 0
foreach ($a in $aud) {
    $lang = if ($a.tags.language) { $a.tags.language } else { 'und' }
    $def = if ([int]$a.disposition.default -eq 1) { 'DEFAULT' } else { '' }
    if ($def) { $defaults++ }
    $lossless = @('flac', 'truehd', 'mlp', 'pcm_s16le', 'pcm_s24le', 'pcm_s32le') -contains $a.codec_name
    $kbps = if ($a.bit_rate) { '{0,6} kbps' -f [int]([double]$a.bit_rate / 1000) } elseif ($lossless) { ' lossless ' } else { '        ? ' }
    Write-Host ("  {0,-8} {1,2}ch {2} {3,-4} {4} {5}" -f $a.codec_name, $a.channels, $kbps, $lang, $def, $a.profile)
    if ($a.codec_name -eq 'pcm_s16le' -or $a.codec_name -eq 'pcm_s24le' -or $a.codec_name -eq 'pcm_s32le') { Bad "LPCM in release (not allowed)" }
    if ($a.codec_name -eq 'flac' -and [int]$a.channels -gt 2) { Warn "multichannel FLAC (allowed only for anime, at staff discretion)" }
    if ($a.codec_name -eq 'dts' -and $a.profile -eq 'DTS-HD MA') { Warn "DTS-HD MA kept (multichannel lossless not allowed at 1080p)" }
}
if ($defaults -ne 1) { Warn ("default tracks: {0} (normally exactly 1)" -f $defaults) }

# ---------- duration of each track and the FLAC encoder ----------
function DurSec([string]$t) {
    if ($t -match '^(\d+):(\d+):([\d.]+)$') { return [int]$matches[1] * 3600 + [int]$matches[2] * 60 + [double]::Parse($matches[3], [Globalization.CultureInfo]::InvariantCulture) }
    return $null
}
$tj = & $ffprobe -v error -show_entries stream=index,codec_type,codec_name:stream_tags=DURATION,language -of json $File | Out-String | ConvertFrom-Json
foreach ($st in @($tj.streams | Where-Object { $_.codec_type -in @('audio', 'subtitle') })) {
    $d = DurSec ([string]$st.tags.DURATION)
    if ($null -eq $d) { continue }
    $what = "{0} #{1} {2} ({3})" -f $st.codec_type, $st.index, $st.codec_name, $st.tags.language
    $fmt = [timespan]::FromSeconds($d).ToString('hh\:mm\:ss')
    if ($st.codec_type -eq 'audio') {
        $diff = $d - $vdur
        if ($diff -lt -5) { Bad ("{0} lasts {1}, the film {2}: the track is truncated or wrong" -f $what, $fmt, [timespan]::FromSeconds($vdur).ToString('hh\:mm\:ss')) }
        elseif ($diff -gt 2) { Write-Host ("  ok    {0}: {1} ({2:0.0}s over the film of {3:hh\:mm\:ss} - padding/commentary, normal)" -f $what, $fmt, $diff, [timespan]::FromSeconds($vdur)) -ForegroundColor DarkGray }
        elseif ($diff -lt -1.5) { Write-Host ("  ok    {0}: {1} ({2:0.0}s under the film - that is the source)" -f $what, $fmt, (-$diff)) -ForegroundColor DarkGray }
        else { Ok ("{0}: {1}, same as the film" -f $what, $fmt) }
    } elseif ($d -lt 0.8 * $vdur) {
        Warn ("{0} ends at {1}, the film at {2}: check whether it is complete" -f $what, $fmt, [timespan]::FromSeconds($vdur).ToString('hh\:mm\:ss'))
    }
}
try {
    $jj = & $mkvmergeJ -J $File | Out-String | ConvertFrom-Json
    foreach ($t in @($jj.tracks | Where-Object { $_.codec -eq 'FLAC' })) {
        $hex = [string]$t.properties.codec_private_data
        $txtCp = ''
        if ($hex) { $bytes = [byte[]]::new($hex.Length / 2); for ($i = 0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($hex.Substring($i * 2, 2), 16) }; $txtCp = [Text.Encoding]::ASCII.GetString($bytes) }
        if ($txtCp -match 'reference (libFLAC [\d.]+)') { Ok ("FLAC #{0}: written with {1}" -f $t.id, $matches[1]) }
        elseif ($txtCp -match '(Lav[fc][\d.]*)') { Bad ("FLAC #{0}: written with {1} (ffmpeg), encode it with flac.exe" -f $t.id, $matches[1]) }
        else { Warn ("FLAC #{0}: no encoder signature, probably made with ffmpeg; redo it with flac.exe" -f $t.id) }
    }
} catch { Warn "could not read the FLAC encoder (mkvmerge -J)" }
# audio suffix in the name vs the first track
$first = if ($aud.Count -gt 0) { $aud[0] } else { $null }
$map = @{ 'ac3' = 'dd'; 'eac3' = 'ddp'; 'dts' = 'dts'; 'flac' = 'flac'; 'aac' = 'aac'; 'truehd' = 'truehd' }
$chLabel = @{ 1 = '1.0'; 2 = '2.0'; 3 = '3.0'; 4 = '4.0'; 5 = '5.0'; 6 = '5.1'; 7 = '6.1'; 8 = '7.1' }
$want = if ($first -and $map.ContainsKey([string]$first.codec_name)) { $map[[string]$first.codec_name] } else { $null }
if ($want) {
    $wantTag = $want + $chLabel[[int]$first.channels]
    if ($nLow -match [regex]::Escape($wantTag)) { Ok ("audio from name: {0}" -f $wantTag.ToUpper()) }
    else { Bad ("name does not state audio ({0} from stream); expected something like {1}" -f $first.codec_name, $wantTag.ToUpper()) }
    if ($first.codec_name -eq 'eac3' -and $nLow -match 'atmos' -and ([string]$first.profile) -notlike '*Atmos*') { Bad "name says Atmos, E-AC3 profile does not have Atmos" }
}

# ---------- subtitles and chapters ----------
$sjson = & $ffprobe -v error -select_streams s -show_entries stream=codec_name:stream_tags=language:stream_disposition=default,forced -of json $File | Out-String | ConvertFrom-Json
$subs = @($sjson.streams)
Write-Host ("[subtitles] {0}" -f $subs.Count)
foreach ($s in $subs) {
    $flags = @()
    if ([int]$s.disposition.default -eq 1) { $flags += 'default' }
    if ([int]$s.disposition.forced -eq 1) { $flags += 'forced' }
    Write-Host ("  {0,-8} {1,-4} {2}" -f $s.codec_name, $s.tags.language, ($flags -join ' '))
}
$eng = @($subs | Where-Object { $_.tags.language -eq 'eng' -or $_.tags.language -eq 'en' }).Count
if ($eng -eq 0) { Warn "no English subtitle" }
$chapters = (& $ffprobe -v error -show_chapters -of json $File | Out-String | ConvertFrom-Json).chapters
Write-Host ("[chapters] {0}" -f @($chapters).Count)
if (@($chapters).Count -eq 0) { Warn "no chapters" }

# ---------- film.py encode log: film.json + x265.log/x264.log ----------
Write-Host "[log]"
$txt = ""
$stats = @()
$srcVid = $null
$script:crfFilm = ''
$fdir = Split-Path $File -Parent
$fjson = Join-Path $fdir 'film.json'
$xlog = ''
$fj = ''
$codecF = ''
if (Test-Path -LiteralPath $fjson) {
    $fj = Get-Content -Raw -LiteralPath $fjson
    if ($fj -match '"crf":\s*([\d.]+)') { $script:crfFilm = $matches[1] }
    # encode.json (written by film.py at encode) = what ACTUALLY ran; beats film.json (--crf given on the command line)
    $ejson = Join-Path $fdir 'encode.json'
    if (Test-Path -LiteralPath $ejson) {
        try {
            $ej = Get-Content -Raw -LiteralPath $ejson | ConvertFrom-Json
            if ($ej.rc -eq '2pass' -and $ej.bitrate) { $script:crfFilm = ('2-pass {0}' -f $ej.bitrate) }
            elseif ($null -ne $ej.crf) { $script:crfFilm = ('{0}' -f $ej.crf) }
        } catch { }
    }
    $codecF = if ($fj -match '"codec":\s*"(\w+)"') { $matches[1] } else { '' }
    $xlog = Join-Path $fdir 'x265.log'
    if ($codecF -eq 'x264') { $xlog = Join-Path $fdir 'x264.log' }
}
if ($xlog -and (Test-Path -LiteralPath $xlog)) {
    $txt = Get-Content -Raw -LiteralPath $xlog
    Write-Host ("  using {0} + film.json (CRF {1})" -f (Split-Path -Leaf $xlog), $(if ($script:crfFilm) { $script:crfFilm } else { '?' }))
    try {
        $srcPath = ''
        if ($fj -match '"source":\s*"((?:[^"\\]|\\.)*)"') { $srcPath = ($matches[1] -replace '\\\\', '\') }
        if ($srcPath -and (Test-Path -LiteralPath $srcPath)) {
            $st = (& $ffprobe -v error -select_streams v:0 -show_entries stream_tags=title -of default=nw=1:nk=1 $srcPath | Out-String)
            $mk = [regex]::Match($st, '(\d+)\s*kbps')
            if ($mk.Success) { $srcVid = [double]$mk.Groups[1].Value / 1000 }
        }
    } catch { }
} else {
    Warn "log not found for $base (film.json + x264.log/x265.log)"
}
if ($txt) {
    # x265 writes progress with \r (bare CR), so we split on \r too; otherwise 'frame I' stays glued into one huge line
    $stats = @([regex]::Split($txt, "[\r\n]+") | Where-Object { $_ -match '(?i)^(x26[45] \[info\]: (frame [ipb]:|consecutive b-frames))|^encoded \d+ frames' })
    $lastI = -1
    for ($k = 0; $k -lt $stats.Count; $k++) { if ($stats[$k] -match '(?i)frame I:') { $lastI = $k } }
    if ($lastI -gt 0) { $stats = $stats[$lastI..($stats.Count - 1)] }
    if ($dv -and $txt -notmatch 'VES muxing with Dolby Vision RPU file successful') {
        if ($hasRpu) { Ok "Dolby Vision: RPU present in stream (injected after encode)" }
        else { Bad "log lacks 'VES muxing ... successful' and the stream has no RPU" }
    }
}

$encHits = @([regex]::Matches($txt, 'encoded (\d+) frames,? (?:in [\d.]+s,? )?\(?([\d.]+) fps\)?, ([\d.]+) kb/s'))
if ($encHits.Count -gt 0) {
    $e = $encHits[$encHits.Count - 1]
    $kb = [double]$e.Groups[3].Value
    $script:encKbpsReal = $kb
    Write-Host ("  final: {0} frames, {1:0.0} Mbps video, {2:0.0} fps" -f $e.Groups[1].Value, ($kb / 1000), $e.Groups[2].Value)
    if ($nLow -match 'small' -and $kb -gt 12000) { Bad ("Compact but {0:0} kbps > 12000" -f $kb) }
    if ($nLow -match 'clear' -and $kb -lt 12000) { Warn ("Transparent but {0:0} kbps < 12000 (read as Compact)" -f $kb) }
}
# ---------- starved rule: B Avg QP vs 75% of the source bitrate ----------
$bqpM = [regex]::Matches($txt, 'frame B:\s*(?:[\d,]+)\s+Avg QP:([\d.]+)')
$bqp = if ($bqpM.Count -gt 0) { [double]$bqpM[$bqpM.Count - 1].Groups[1].Value } else { $null }
    $encMbps = if ($encKbpsReal) { [double]$encKbpsReal / 1000 } else { $null }
    if ($bqp -and $srcVid) {
        $cap75 = [math]::Round($srcVid * 0.75, 1)
        $target = [math]::Round([math]::Min($bqp, $cap75), 1)
        Write-Host ""
        Write-Host "[starved]  B QP vs 75% of source" -ForegroundColor Cyan
        Write-Host ("  B Avg QP {0:0.00}  ->  {0:0.0} Mbps" -f $bqp)
        Write-Host ("  75% of source ({0:0.0} Mbps)  ->  {1:0.0} Mbps" -f $srcVid, $cap75)
        Write-Host ("  target = min(...) = {0:0.0} Mbps" -f $target)
        if ($v.codec_name -eq 'hevc') {
            # staff: for x265, aim ~1 Mbps above the B-frame QP
            $target = [math]::Round($target + 1, 1)
            Write-Host ("  x265: +1 Mbps over target -> {0:0.0} Mbps" -f $target)
        }
        if ($encMbps) {
            $delta = $encMbps - $target
            Write-Host ("  encode {0:0.0} Mbps  ({1:0.0} vs target)" -f $encMbps, $delta)
            if ([math]::Abs($delta) -le ($target * 0.08)) { Ok "close to target" }
            elseif ($delta -lt 0) {
                if ($nLow -match 'small' -and $target -gt 12) {
                    Warn ("under target: it does not fit in Compact (12 Mbps); staff may ask for Transparent up to {0:0.0} Mbps" -f $target)
                }
                else { Warn ("under target by {0:0.0} Mbps; if staff asks, the reason is the tier, not the encode" -f ([math]::Abs($delta))) }
            }
            else { Warn ("over target by {0:0.0} Mbps; not a problem, it just uses more bitrate" -f $delta) }
        }
    }

    if ($stats.Count -gt 0) {
        $sets = [regex]::Matches($txt, '(?i)x26[45] \[info\]: frame I:').Count
        $note = if ($sets -gt 1) { " (the log has $sets passes; showing the last one)" } else { "" }
        Write-Host ("  stats" + $note + ":") -ForegroundColor Cyan
        foreach ($s in $stats) { Write-Host "    $s" }
    }

# ---------- CRF result in plan.txt ----------
try {
    $planPath = Join-Path (Split-Path $File -Parent) 'plan.txt'
    if ((Test-Path $planPath) -and $bqp -and $script:encKbpsReal) {
        $lines = @([IO.File]::ReadAllLines($planPath))
        $keep = @()
        $inBlock = $false
        foreach ($l in $lines) {
            if ($l -match '^\[CRF (?:rezultat|result)\]') { $inBlock = $true; continue }
            if ($inBlock -and $l -match '^\[') { $inBlock = $false }
            if (-not $inBlock) { $keep += $l }
        }
        $crfUsed = ''
        if ($txt) { $mc2 = [regex]::Match($txt, '--crf ([\d.]+)'); if ($mc2.Success) { $crfUsed = $mc2.Groups[1].Value } }
        # x265.log written by film.py has no command line, but has 'Rate Control / qCompress : CRF-18.2 / 0.60'
        if (-not $crfUsed -and $txt) { $mc3 = [regex]::Match($txt, 'Rate Control / qCompress\s*:\s*CRF-([\d.]+)'); if ($mc3.Success) { $crfUsed = $mc3.Groups[1].Value } }
        if (-not $crfUsed -and $script:crfFilm) { $crfUsed = $script:crfFilm }
        $blk = @()
        $blk += '[CRF result]'
        if ($crfUsed) { $blk += ('  CRF used: {0}' -f $crfUsed) }
        $blk += ('  bitrate: {0} kbps' -f [int]$script:encKbpsReal)
        $blk += ('  B Avg QP: {0:0.00}  ->  target {1:0.0} Mbps' -f $bqp, $target)
        if ($encMbps) { $blk += ('  verdict: {0:0.0} Mbps ({1:0.0} vs target)' -f $encMbps, ($encMbps - $target)) }
        [IO.File]::WriteAllLines($planPath, ($keep + $blk), (New-Object Text.UTF8Encoding($false)))
        Write-Host ("  In plan.txt: [CRF result] written.") -ForegroundColor DarkGray
    }
} catch { }

# ---------- the row in _releases.csv ----------
$csv = Join-Path $WorkRoot '_releases.csv'
function IsLoggedFilm([string]$file, [string]$root) {
    # a film folder directly under the work root; test folders (_tests, _x265_tests, _anything) never count
    $sep = [char[]]@('\', '/')
    $folder = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($file))
    $rootFull = [IO.Path]::GetFullPath($root).TrimEnd($sep)
    if (([IO.Path]::GetDirectoryName($folder)).TrimEnd($sep) -ne $rootFull) { return $false }
    if ([IO.Path]::GetFileName($folder).StartsWith('_')) { return $false }
    return ($rootFull -split '[\\/]') -notcontains '_tests'
}
if (-not (IsLoggedFilm $File $WorkRoot)) {
    Write-Host ("[releases.csv] skip: not a film folder of " + $WorkRoot) -ForegroundColor DarkYellow
} elseif (Test-Path -LiteralPath $csv) {
    # only real release names enter the log: one of the groups, optionally v2 / 2 (not _muxed, Clear222)
    if ($base -notmatch "-($groupRe)(v?[2-9])?$") {
        Write-Host ("[releases.csv] skip: name does not end in " + $groupText + " (optionally v2): " + $base) -ForegroundColor DarkYellow
    } else {
    $tier = ''
    if ($base -match "-($groupRe)(v?[2-9])?$") { $tier = [string]$groups[$matches[1]]; if ($tier -eq 'any') { $tier = '' } }
    $codec = if ($v.codec_name -eq 'hevc') { 'x265' } else { 'x264' }
    $crf = ''
    if ($txt) { $mc = [regex]::Match($txt, '--crf ([\d.]+)'); if ($mc.Success) { $crf = $mc.Groups[1].Value } }
    if (-not $crf -and $txt) { $mc4 = [regex]::Match($txt, 'Rate Control / qCompress\s*:\s*CRF-([\d.]+)'); if ($mc4.Success) { $crf = $mc4.Groups[1].Value } }
    if (-not $crf -and $script:crfFilm -and $script:crfFilm -notlike '2-pass*') { $crf = $script:crfFilm }
    $kbVal = if ($script:encKbpsReal) { [int]$script:encKbpsReal } else { '' }
    $qpVal = if ($bqp) { '{0:0.00}' -f $bqp } else { '' }
    $srcVal = if ($srcVid) { [int]($srcVid * 1000) } else { '' }
    $rows = @([IO.File]::ReadAllLines($csv))
    # names with and without .REPACK are the same release
    $cand = @($base)
    if ($base -match '\.REPACK\.') { $cand += ($base -replace '\.REPACK\.', '.') }
    else { $cand += ($base -replace '\.1080p\.', '.1080p.REPACK.') }
    $idx = -1
    for ($i = 0; $i -lt $rows.Count; $i++) {
        foreach ($c in $cand) {
            if ($rows[$i] -match ('^' + [regex]::Escape($c) + ',')) {
                $idx = $i; $base = $c
                if ($c -match '\.REPACK\.') { $rpTag = 'REPACK' }
                break
            }
        }
        if ($idx -ge 0) { break }
    }
    $audioTag = if ($first -and $map.ContainsKey([string]$first.codec_name)) { ($map[[string]$first.codec_name] + $chLabel[[int]$first.channels]).ToUpper() } else { '' }
    $srcTag = if ($nLow -match '[. _-]web-?rip[. _-]') { 'WEBRip' } elseif ($nLow -match '[. _-]web-?dl[. _-]') { 'WEB-DL' } elseif ($nLow -match '[. _-]uhd[. _-]') { 'UHD.BluRay' } else { 'BluRay' }
    $rpTag = if ($nLow -match 'repack') { 'REPACK' } else { '' }
    $rec = ''
    if ($idx -ge 0) {
        $cells = $rows[$idx] -split ','
        if ($cells.Count -ge 8) { $rec = $cells[7] }
        # keep REPACK from the existing row even if the local file does not have it in its name yet
        if ($cells.Count -ge 6 -and $cells[5] -eq 'REPACK') { $rpTag = 'REPACK' }
    }
    # the CRF the tests recommended (film test writes it)
    try {
        $points = Get-Content -Raw -LiteralPath (Join-Path $fdir 'tests\crf_points.json') -ErrorAction Stop | ConvertFrom-Json
        if ($null -ne $points.recommended) { $rec = ([double]$points.recommended).ToString('0.##', [Globalization.CultureInfo]::InvariantCulture) }
    } catch { }
    $line = (@($base, $tier, $codec, $audioTag, $srcTag, $rpTag, $crf, $rec, $kbVal, $qpVal, $srcVal, (Get-Date -Format 'yyyy-MM-dd')) -join ',')
    if ($idx -ge 0) { $rows[$idx] = $line } else { $rows += $line }
    if (-not $rows[0].StartsWith('film,')) { $rows = @('film,tier,codec,audio,source,repack,crf,crf_rec,kbps,bqp,sursa_kbps,data') + $rows }
    [IO.File]::WriteAllLines($csv, $rows)
    Write-Host ("[releases.csv] row written: {0} ({1}, {2}, CRF {3})" -f $base, $tier, $codec, $(if ($crf) { $crf } else { '?' }))
}
}

# ---------- attachments ----------
Write-Host "[attachments]"
$mkvmerge = $mkvmergeJ
$mkvpropedit = Join-Path $mkvBin 'mkvpropedit.exe'
$atts = @()
try { $aj = & $mkvmerge -J $File | Out-String | ConvertFrom-Json; $atts = @($aj.attachments) } catch { }
if ($atts.Count -eq 0) { Ok "none" }
else {
    Write-Host ("  ERROR {0} attachments in file:" -f $atts.Count) -ForegroundColor Red
    foreach ($a in $atts) { Write-Host ("    id {0}: {1} ({2})" -f $a.id, $a.file_name, $a.content_type) -ForegroundColor Red }
    $script:fail++
    if (-not $NoPrompt) {
        foreach ($a in $atts) { & $mkvpropedit $File --delete-attachment $a.id | Out-Null }
        $aj = & $mkvmerge -J $File | Out-String | ConvertFrom-Json
        if (@($aj.attachments).Count -eq 0) { Ok "attachments removed"; $script:fail-- }
        else { Write-Host "  WARNING: attachments remain" -ForegroundColor Red }
    }
    else { Write-Host "  (-NoPrompt: file not touched; run without it to remove them)" -ForegroundColor Yellow }
}

# ---------- existing tags ----------
Write-Host "[tags]"
$mkvextract = Join-Path $mkvBin 'mkvextract.exe'
$tagsTxt = ''
try { $tagsTxt = (& $mkvextract $File tags - 2>$null | Out-String) } catch { }
$found = @{}
$nm = $null
foreach ($line in ($tagsTxt -split "`n")) {
    if ($line -match '<Name>(IMDB|TMDB|TVDB2?|TVDB)</Name>') { $nm = $Matches[1] }
    elseif ($line -match '<String>(.+?)</String>' -and $nm) { $found[$nm] = $Matches[1].Trim(); $nm = $null }
}
if ($found.Count -eq 0) { Warn "no IMDB/TMDB in the container (add them with tags.bat)" }
else {
    if ($found.ContainsKey('IMDB')) { Write-Host ("  IMDB   {0}" -f $found['IMDB']) -ForegroundColor Yellow }
    if ($found.ContainsKey('TMDB')) { Write-Host ("  TMDB   {0}" -f $found['TMDB']) -ForegroundColor Yellow }
    if ($found.ContainsKey('TVDB')) { Write-Host ("  TVDB   {0}" -f $found['TVDB']) -ForegroundColor Yellow }
    if ($found.ContainsKey('TVDB2')) { Write-Host ("  TVDB2  {0}" -f $found['TVDB2']) -ForegroundColor Yellow }
    if ($found.ContainsKey('IMDB') -and $found.ContainsKey('TMDB')) { Ok "IMDB and TMDB present" }
    else { Warn "incomplete tags: IMDB or TMDB missing" }
}

Write-Host ""
if ($fail -eq 0 -and $warn -eq 0) { Write-Host "OK: nothing to fix." -ForegroundColor Green; exit 0 }
if ($fail -eq 0) { Write-Host ("Done, with {0} warnings." -f $warn) -ForegroundColor Yellow; exit 0 }
Write-Host ("{0} problems, {1} warnings. Fix before upload." -f $fail, $warn) -ForegroundColor Red
exit 1
