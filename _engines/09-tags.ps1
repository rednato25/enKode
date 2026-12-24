# Remove the muxed cover and put the IMDB/TMDB tags (and TVDB for series) in the container.
# Format: film = one 50 block; series = 70 block (collection).
# The file title, PART_NUMBER and TOTAL_PARTS are left out unless you explicitly ask for them.
param(
    [Parameter(Mandatory = $true)][Alias("File")][string]$Path,
    [string]$Imdb,
    [string]$Tmdb,
    [string]$Tvdb,
    [string]$Title,
    [string]$Season,
    [string]$Parts,
    [string]$Type,
    [string]$EpisodeImdb,
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$tools = 'C:\Program Files\MKVToolNix'
$propedit = Join-Path $tools "mkvpropedit.exe"
$merge = Join-Path $tools "mkvmerge.exe"
$extract = Join-Path $tools "mkvextract.exe"

foreach ($t in @($propedit, $merge, $extract)) {
    if (-not (Test-Path $t)) { Write-Host "Missing $t" -ForegroundColor Red; exit 1 }
}
if (-not (Test-Path $Path)) { Write-Host "Not found: $Path" -ForegroundColor Red; exit 1 }

function New-Simple([string]$name, [string]$value) {
    return "    <Simple>`n      <Name>$name</Name>`n      <String>$value</String>`n    </Simple>`n"
}

function New-Tag([string]$level, [string]$body) {
    return "  <Tag>`n    <Targets>`n      <TargetTypeValue>$level</TargetTypeValue>`n    </Targets>`n$body  </Tag>`n"
}

# What we process: one file or all .mkv files in a folder
if (Test-Path $Path -PathType Container) {
    $files = @(Get-ChildItem -LiteralPath $Path -Filter *.mkv -File | Sort-Object Name)
    if ($files.Count -eq 0) { Write-Host "The folder has no .mkv files" -ForegroundColor Red; exit 1 }
    Write-Host ""
    Write-Host "Folder: $(Split-Path $Path -Leaf)  ($($files.Count) files)" -ForegroundColor Cyan
}
else {
    $files = @(Get-Item -LiteralPath $Path)
    Write-Host ""
    Write-Host "File: $($files[0].Name)" -ForegroundColor Cyan
}

if (-not $Imdb) { $Imdb = Read-Host "IMDb id (tt...) or link" }
if (-not $Tmdb) { $Tmdb = Read-Host "TMDb id (tv/..., movie/... or link)" }
if (-not $Tvdb) { $Tvdb = Read-Host "TVDB id (Enter = do not add)" }

if ($Imdb -match 'title/(tt\d+)') { $Imdb = $Matches[1] }
if ($Imdb -match '^\d+$') { $Imdb = "tt$Imdb" }
if ($Imdb -notmatch '^tt\d{5,}$') { Write-Host "IMDb looks odd: $Imdb" -ForegroundColor Red; exit 1 }

$tmdbKind = ""
if ($Tmdb -match '/tv/(\d+)') { $tmdbKind = "tv"; $Tmdb = $Matches[1] }
elseif ($Tmdb -match '/movie/(\d+)') { $tmdbKind = "movie"; $Tmdb = $Matches[1] }
elseif ($Tmdb -match '^(tv|movie)/(\d+)$') { $tmdbKind = $Matches[1]; $Tmdb = $Matches[2] }
if ($Tmdb -notmatch '^\d+$') { Write-Host "TMDb looks odd: $Tmdb" -ForegroundColor Red; exit 1 }

$tvdbValue = ""
if ($Tvdb) {
    if ($Tvdb -match 'movies/(\d+)') { $tvdbValue = "movies/$($Matches[1])" }
    elseif ($Tvdb -match '(\d+)') { $tvdbValue = $Matches[1] }
}

$first = $files[0].Name
$epMatch = [regex]::Match($first, '(?i)S(\d{1,2})E(\d{1,3})')
if ($Type) { $isTv = ($Type -match '(?i)^tv') }
elseif ($tmdbKind) { $isTv = ($tmdbKind -eq "tv") }
elseif ($Season -or $Tvdb -or $epMatch.Success) { $isTv = $true }
else { $isTv = $false }

if (-not $tmdbKind) { $tmdbKind = if ($isTv) { "tv" } else { "movie" } }
$tmdbValue = "$tmdbKind/$Tmdb"

if ($isTv -and -not $Season -and $epMatch.Success) { $Season = $epMatch.Groups[1].Value }
if ($Season -and $Season -notmatch '^\d+$') { Write-Host "Season looks odd: $Season" -ForegroundColor Red; exit 1 }
if ($Parts -and $Parts -notmatch '^\d+$') { Write-Host "Number of parts looks odd: $Parts" -ForegroundColor Red; exit 1 }

$epImdbs = @()
if ($EpisodeImdb) { $epImdbs = @($EpisodeImdb -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }

$kind = if ($isTv) { "series" } else { "movie" }
Write-Host "Type: $kind   IMDB=$Imdb   TMDB=$tmdbValue$(if ($tvdbValue) { "   TVDB=$tvdbValue" })" -ForegroundColor Cyan
if ($isTv -and $Parts) { Write-Host "Season $Season, $Parts episodes" -ForegroundColor Cyan }
Write-Host ""

function Get-ExistingTags([string]$path) {
    $dump = ''
    try { $dump = (& $extract $path tags - 2>$null | Out-String) } catch { }
    $h = @{}
    $n = $null
    foreach ($line in ($dump -split "`n")) {
        if ($line -match '<Name>(IMDB|TMDB|TVDB2?|TVDB)</Name>') { $n = $Matches[1] }
        elseif ($line -match '<String>(.+?)</String>' -and $n) { $h[$n] = $Matches[1].Trim(); $n = $null }
    }
    return $h
}

# tags already present?
$existing = @{}
foreach ($f in $files) {
    $h = Get-ExistingTags $f.FullName
    if ($h.Count -gt 0) { $existing[$f.FullName] = $h }
}
$replace = $true
if ($existing.Count -gt 0) {
    Write-Host ""
    Write-Host "WARNING: these files already have tags in the container:" -ForegroundColor Red
    foreach ($k in $existing.Keys) {
        $vals = ($existing[$k].GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join '  '
        Write-Host ("  {0}" -f (Split-Path $k -Leaf)) -ForegroundColor Red
        Write-Host ("    {0}" -f $vals) -ForegroundColor Red
    }
    if (-not $Force) {
        $ans = Read-Host "Replace them with the new values? [y/N]"
        $ans = "$ans".Trim()
        $replace = ($ans -match '(?i)^(y|yes|da|d)$')
    }
    if (-not $replace) { Write-Host "Keeping the existing tags; skipping files that already have them." -ForegroundColor Yellow }
}

function Get-ExistingTags([string]$path) {
    $dump = ''
    try { $dump = (& $extract $path tags - 2>$null | Out-String) } catch { }
    $h = @{}
    $n = $null
    foreach ($line in ($dump -split "`n")) {
        if ($line -match '<Name>(IMDB|TMDB|TVDB2?|TVDB)</Name>') { $n = $Matches[1] }
        elseif ($line -match '<String>(.+?)</String>' -and $n) { $h[$n] = $Matches[1].Trim(); $n = $null }
    }
    return $h
}

# tags already present?
$existing = @{}
foreach ($f in $files) {
    $h = Get-ExistingTags $f.FullName
    if ($h.Count -gt 0) { $existing[$f.FullName] = $h }
}
$replace = $true
if ($existing.Count -gt 0) {
    Write-Host ""
    Write-Host "WARNING: these files already have tags in the container:" -ForegroundColor Red
    foreach ($k in $existing.Keys) {
        $vals = ($existing[$k].GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join '  '
        Write-Host ("  {0}" -f (Split-Path $k -Leaf)) -ForegroundColor Red
        Write-Host ("    {0}" -f $vals) -ForegroundColor Red
    }
    if (-not $Force) {
        $ans = Read-Host "Replace them with the new values? [y/N]"
        $ans = "$ans".Trim()
        $replace = ($ans -match '(?i)^(y|yes|da|d)$')
    }
    if (-not $replace) { Write-Host "Keeping the existing tags; skipping files that already have them." -ForegroundColor Yellow }
}

# attachments: always removed (cover.jpg does not belong in a release)
$attMap = @{}
foreach ($f in $files) {
    try {
        $j = & $merge -J $f.FullName | Out-String | ConvertFrom-Json
        $a = @($j.attachments)
        if ($a.Count -gt 0) { $attMap[$f.FullName] = $a }
    } catch { }
}
$removeAtt = $true

function Get-ExistingTags([string]$path) {
    $dump = ''
    try { $dump = (& $extract $path tags - 2>$null | Out-String) } catch { }
    $h = @{}
    $n = $null
    foreach ($line in ($dump -split "`n")) {
        if ($line -match '<Name>(IMDB|TMDB|TVDB2?|TVDB)</Name>') { $n = $Matches[1] }
        elseif ($line -match '<String>(.+?)</String>' -and $n) { $h[$n] = $Matches[1].Trim(); $n = $null }
    }
    return $h
}

# tags already present?
$existing = @{}
foreach ($f in $files) {
    $h = Get-ExistingTags $f.FullName
    if ($h.Count -gt 0) { $existing[$f.FullName] = $h }
}
$replace = $true
if ($existing.Count -gt 0) {
    Write-Host ""
    Write-Host "WARNING: these files already have tags in the container:" -ForegroundColor Red
    foreach ($k in $existing.Keys) {
        $vals = ($existing[$k].GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join '  '
        Write-Host ("  {0}" -f (Split-Path $k -Leaf)) -ForegroundColor Red
        Write-Host ("    {0}" -f $vals) -ForegroundColor Red
    }
    if (-not $Force) {
        $ans = Read-Host "Replace them with the new values? [y/N]"
        $ans = "$ans".Trim()
        $replace = ($ans -match '(?i)^(y|yes|da|d)$')
    }
    if (-not $replace) { Write-Host "Keeping the existing tags; skipping files that already have them." -ForegroundColor Yellow }
}

function Get-ExistingTags([string]$path) {
    $dump = ''
    try { $dump = (& $extract $path tags - 2>$null | Out-String) } catch { }
    $h = @{}
    $n = $null
    foreach ($line in ($dump -split "`n")) {
        if ($line -match '<Name>(IMDB|TMDB|TVDB2?|TVDB)</Name>') { $n = $Matches[1] }
        elseif ($line -match '<String>(.+?)</String>' -and $n) { $h[$n] = $Matches[1].Trim(); $n = $null }
    }
    return $h
}

# tags already present?
$existing = @{}
foreach ($f in $files) {
    $h = Get-ExistingTags $f.FullName
    if ($h.Count -gt 0) { $existing[$f.FullName] = $h }
}
$replace = $true
if ($existing.Count -gt 0) {
    Write-Host ""
    Write-Host "WARNING: these files already have tags in the container:" -ForegroundColor Red
    foreach ($k in $existing.Keys) {
        $vals = ($existing[$k].GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join '  '
        Write-Host ("  {0}" -f (Split-Path $k -Leaf)) -ForegroundColor Red
        Write-Host ("    {0}" -f $vals) -ForegroundColor Red
    }
    if (-not $Force) {
        $ans = Read-Host "Replace them with the new values? [y/N]"
        $ans = "$ans".Trim()
        $replace = ($ans -match '(?i)^(y|yes|da|d)$')
    }
    if (-not $replace) { Write-Host "Keeping the existing tags; skipping files that already have them." -ForegroundColor Yellow }
}

# attachments: show them and ask once for the whole run
$attMap = @{}
foreach ($f in $files) {
    try {
        $j = & $merge -J $f.FullName | Out-String | ConvertFrom-Json
        $a = @($j.attachments)
        if ($a.Count -gt 0) { $attMap[$f.FullName] = $a }
    } catch { }
}
$removeAtt = $true
if ($attMap.Count -gt 0 -and -not $Force) {
    Write-Host ""
    Write-Host "These files have muxed attachments:" -ForegroundColor Yellow
    foreach ($k in $attMap.Keys) {
        $names = ($attMap[$k] | ForEach-Object { $_.file_name }) -join ', '
        Write-Host ("  {0}  ({1})" -f (Split-Path $k -Leaf), $names) -ForegroundColor Yellow
    }
    $a2 = Read-Host "Remove them? [Y/n]"
    $a2 = "$a2".Trim()
    $removeAtt = ($a2 -notmatch '(?i)^(n|no|nu)$')
}

$ok = 0
$bad = 0
$skipped = 0
$i = 0
foreach ($f in $files) {
    $att = -1
    $tagOk = $false
    $i++

    if (-not $replace -and $existing.ContainsKey($f.FullName)) {
        Write-Host "SKIP    $($f.Name)  (already has tags)" -ForegroundColor Yellow
        $skipped++
        continue
    }

    if ($isTv) {
        $body = (New-Simple "IMDB" $Imdb) + (New-Simple "TMDB" $tmdbValue)
        if ($tvdbValue) {
            if ($tvdbValue -like "movies/*") { $body += (New-Simple "TVDB2" $tvdbValue) }
            else { $body += (New-Simple "TVDB" $tvdbValue) }
        }
        $blocks = New-Tag 70 $body

        if ($Parts) {
            $seasonBody = (New-Simple "PART_NUMBER" $Season) + (New-Simple "TOTAL_PARTS" $Parts)
            $blocks += New-Tag 60 $seasonBody
        }

        $epImdb = if ($epImdbs.Count -ge $i) { $epImdbs[$i - 1] } else { "" }
        if ($epImdb) {
            if ($epImdb -match 'title/(tt\d+)') { $epImdb = $Matches[1] }
            if ($epImdb -match '^\d+$') { $epImdb = "tt$epImdb" }
            $m = [regex]::Match($f.Name, '(?i)S(\d{1,2})E(\d{1,3})')
            $ep = if ($m.Success) { ([int]$m.Groups[2].Value).ToString() } else { $i.ToString() }
            $epBody = (New-Simple "PART_NUMBER" $ep) + (New-Simple "IMDB" $epImdb)
            $blocks += New-Tag 50 $epBody
        }
    }
    else {
        $body = (New-Simple "IMDB" $Imdb) + (New-Simple "TMDB" $tmdbValue)
        if ($tvdbValue) {
            if ($tvdbValue -like "movies/*") { $body += (New-Simple "TVDB2" $tvdbValue) }
            else { $body += (New-Simple "TVDB2" "movies/$tvdbValue") }
        }
        $blocks = New-Tag 50 $body
    }

    $xml = "<?xml version=`"1.0`" encoding=`"UTF-8`"?>`n<!DOCTYPE Tags SYSTEM `"matroskatags.dtd`">`n<Tags>`n$blocks</Tags>`n"

    $tagsFile = [IO.Path]::Combine($env:TEMP, "mkvtags-$i.xml")
    [IO.File]::WriteAllText($tagsFile, $xml, (New-Object System.Text.UTF8Encoding($false)))

    try {
        # 1. The cover and any other attachment
        if ($removeAtt -and $attMap.ContainsKey($f.FullName)) {
            foreach ($a in $attMap[$f.FullName]) {
                if ($a) {
                    Write-Host "  - removing attachment $($a.id): $($a.file_name)"
                    & $propedit $f.FullName --delete-attachment $a.id | Out-Null
                }
            }
        }

        # 2. The tags
        & $propedit $f.FullName --tags "global:$tagsFile" | Out-Null

        # 3. The file title, only if given
        if ($Title) {
            & $propedit $f.FullName --edit info --set "title=$Title" | Out-Null
        }

        # 4. Verify on the already written file
        $json = & $merge -J $f.FullName | Out-String | ConvertFrom-Json
        $att = @($json.attachments).Count
        $check = [IO.Path]::Combine($env:TEMP, "mkvtags-check-$i.xml")
        if (Test-Path $check) { Remove-Item $check -Force }
        & $extract $f.FullName tags $check 2>$null | Out-Null
        $dump = if (Test-Path $check) { Get-Content $check -Raw } else { "" }
        if (Test-Path $check) { Remove-Item $check -Force }
        $tagOk = ($dump -match [regex]::Escape($Imdb)) -and ($dump -match [regex]::Escape($tmdbValue))
    }
    catch {
        Write-Host "  ERROR on $($f.Name): $($_.Exception.Message)" -ForegroundColor Red
        $tagOk = $false
    }
    if (Test-Path $tagsFile) { Remove-Item $tagsFile -Force }

    if (($att -eq 0) -and $tagOk) {
        Write-Host "OK      $($f.Name)" -ForegroundColor Green
        $ok++
    }
    else {
        Write-Host "WARNING $($f.Name)  attachment=$att  tags=$tagOk" -ForegroundColor Red
        $bad++
    }
}

Write-Host ""
$parts = @()
if ($ok -gt 0) { $parts += "$ok modified" }
if ($skipped -gt 0) { $parts += "$skipped skipped" }
if ($bad -gt 0) { $parts += "$bad with problems" }
if ($parts.Count -eq 0) { $parts += "nothing to do" }
$line = "Done: " + ($parts -join ", ") + "."
if ($bad -gt 0) { Write-Host $line -ForegroundColor Yellow } elseif ($ok -gt 0) { Write-Host $line -ForegroundColor Green } else { Write-Host $line -ForegroundColor Yellow }
if ($ok -gt 0) { Write-Host "The hash changed: make a new torrent from these files." }
