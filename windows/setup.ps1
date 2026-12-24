<#
Sets up enKode on Windows, in one folder of your own: the engine, Python with VapourSynth and VSView, and the tools.
The app starts this on its first run. It needs no administrator rights and can be run again: what is there is kept.

  powershell -ExecutionPolicy Bypass -File setup.ps1 -Base D:\enKode -Group MYGROUP

  -Base FOLDER    where everything goes: FOLDER\tools and FOLDER\work (films)
  -Group NAME     the group at the end of your release names
  -Dee FOLDER     your own copy of DEE (the folder with dee_ddp_encoder.exe)
  -EngineOnly     only replace the engine with the one next to this script
#>
param(
    [Parameter(Mandatory = $true)][string]$Base,
    [string]$Group = '',
    [string]$Dee = '',
    [switch]$EngineOnly
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$here = $PSScriptRoot
$Base = [IO.Path]::GetFullPath($Base)
$tools = Join-Path $Base 'tools'
$work = Join-Path $Base 'work'
$curl = Join-Path $env:SystemRoot 'System32\curl.exe'
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
$steps = 9
$script:step = 0

function Step([string]$text) {
    $share = $script:step / $steps
    $full = [int][Math]::Floor($share * 16)
    $script:step++
    Write-Output ("Setup [{0}{1}] {2}/{3} {4}%" -f ('#' * $full), ('-' * (16 - $full)), $script:step, $steps, [int](100 * $share))
    Write-Output "== $text"
}
function WriteText([string]$path, [string]$text) { [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $false)) }
function Native([string]$what) { if ($LASTEXITCODE -ne 0) { throw "$what failed (code $LASTEXITCODE)" } }

# ---------------------------------------------------------------- the engine
function Install-Engine {
    # The old engine is moved aside first and comes back when anything goes wrong.
    $from = Join-Path $here 'tools'
    if (-not (Test-Path (Join-Path $from 'film.py'))) { throw "the engine is missing next to this script ($from)" }
    New-Item -ItemType Directory -Force $tools | Out-Null
    $aside = Join-Path $tools '.engine-before'
    if (Test-Path $aside) { Remove-Item -LiteralPath $aside -Recurse -Force }
    New-Item -ItemType Directory $aside | Out-Null
    $moved = @(); $placed = @()
    try {
        foreach ($item in Get-ChildItem -LiteralPath $from -Force) {
            $target = Join-Path $tools $item.Name
            if (Test-Path -LiteralPath $target) {
                Move-Item -LiteralPath $target (Join-Path $aside $item.Name)
                $moved += $item.Name
            }
            $placed += $item.Name
            Copy-Item -LiteralPath $item.FullName $target -Recurse
        }
    } catch {
        foreach ($name in $placed) { Remove-Item -LiteralPath (Join-Path $tools $name) -Recurse -Force -ErrorAction SilentlyContinue }
        foreach ($name in $moved) { Move-Item -LiteralPath (Join-Path $aside $name) (Join-Path $tools $name) }
        throw "the engine could not be replaced (is a job running?): $_"
    }
    Remove-Item -LiteralPath $aside -Recurse -Force -ErrorAction SilentlyContinue
}

if ($EngineOnly) {
    Install-Engine
    Write-Output 'The engine is up to date.'
    exit 0
}

# ---------------------------------------------------------------- downloads
function Get-File([string]$url, [string]$path) {
    # A connection can go silent for ever: give up on it after 20 seconds without data and start again.
    foreach ($try in 1..5) {
        & $curl -fL --connect-timeout 20 --speed-limit 1024 --speed-time 20 -sS -H 'Accept: application/vnd.github+json, */*' -o $path $url
        if ($LASTEXITCODE -eq 0) { return }
        if ($LASTEXITCODE -eq 22) { break }      # the server said no
        Write-Output "   no answer, trying again ($try)"
        Start-Sleep (2 * $try)
    }
    throw "could not download $url"
}
# Downloads a file of the newest release and checks it against the checksum GitHub has for it.
function Get-Asset([string]$repository, [string]$pattern, [string]$path) {
    $answer = Join-Path $temp 'release.json'
    try { Get-File "https://api.github.com/repos/$repository/releases/latest" $answer }
    catch { throw "GitHub did not answer for $repository; try again later" }
    $asset = ([IO.File]::ReadAllText($answer) | ConvertFrom-Json).assets | Where-Object { $_.name -match $pattern } | Select-Object -First 1
    if (-not $asset) { throw "$repository has no file for Windows" }
    Write-Output "   $($asset.name)"
    Get-File $asset.browser_download_url $path
    if ($asset.digest -like 'sha256:*' -and (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $asset.digest.Substring(7)) {
        throw "the download of $($asset.name) is damaged"
    }
}
function Expand([string]$archive) {
    $folder = "$archive.d"
    New-Item -ItemType Directory -Force $folder | Out-Null
    & $tar -xf $archive -C $folder
    Native "unpacking $(Split-Path $archive -Leaf)"
    $folder
}
function Place([string]$folder, [string]$name, [string]$target, [string]$under = '') {
    $file = Get-ChildItem -LiteralPath $folder -Recurse -File -Filter $name | Where-Object { $_.FullName -like "*$under*" } | Select-Object -First 1
    if (-not $file) { throw "$name is not in the download" }
    New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
    Copy-Item -LiteralPath $file.FullName $target -Force
}

$temp = Join-Path ([IO.Path]::GetTempPath()) ('enkode-setup-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory $temp | Out-Null
try {
    if (-not [Environment]::Is64BitOperatingSystem) { throw 'enKode needs a 64-bit Windows' }
    $cpu = Add-Type -Name Cpu -Namespace EnKode -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern bool IsProcessorFeaturePresent(int feature);'
    if (-not $cpu::IsProcessorFeaturePresent(40)) { throw 'this processor has no AVX2, which the encoders need' }
    if ($Group -and $Group -notmatch '^[A-Za-z0-9_]+$') { throw 'a group name has only letters, digits and _' }
    if ($Dee -and -not (Test-Path (Join-Path $Dee 'dee_ddp_encoder.exe'))) { throw "$Dee has no dee_ddp_encoder.exe" }
    $free = (New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($Base))).AvailableFreeSpace
    if ($free -lt 5GB) { throw ("{0} has {1:N1} GB free; the tools need 5 GB, and films much more" -f [IO.Path]::GetPathRoot($Base), ($free / 1GB)) }

    New-Item -ItemType Directory -Force $tools | Out-Null
    try { $lock = [IO.File]::Open("$tools\.setup-lock", 'OpenOrCreate', 'ReadWrite', 'None') }
    catch { throw 'another setup is running for this folder' }
    Step "enKode in $Base"
    New-Item -ItemType Directory -Force "$tools\bin", "$tools\audio", "$tools\felbaker", "$tools\vsplugins\ffms2", $work | Out-Null
    Install-Engine
    if ($Group) { WriteText "$tools\groups.json" "{`"$Group`": `"any`"}`n" }
    elseif (-not (Test-Path "$tools\groups.json")) { WriteText "$tools\groups.json" "{`"NoGroup`": `"any`"}`n" }

    Step 'Python'
    if (-not (Test-Path "$tools\bin\uv.exe")) {
        Get-Asset 'astral-sh/uv' '^uv-x86_64-pc-windows-msvc\.zip$' "$temp\uv.zip"
        Place (Expand "$temp\uv.zip") 'uv.exe' "$tools\bin\uv.exe"
    }
    $env:UV_PYTHON_INSTALL_DIR = "$tools\python"
    $env:UV_CACHE_DIR = "$temp\uv-cache"
    $env:UV_NO_CONFIG = '1'
    $env:UV_PYTHON_INSTALL_BIN = '0'
    $env:UV_PYTHON_INSTALL_REGISTRY = '0'
    & "$tools\bin\uv.exe" python install -q 3.14
    Native 'installing Python'
    $python = Get-ChildItem "$tools\python" -Directory -Filter 'cpython-3.14.*' | Where-Object { Test-Path "$($_.FullName)\python.exe" } |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1 | ForEach-Object { "$($_.FullName)\python.exe" }
    if (-not $python) { throw 'Python was not installed' }

    Step 'VapourSynth and VSView (the largest download)'
    & "$tools\bin\uv.exe" pip install -q --upgrade --python $python --break-system-packages --link-mode copy pip vapoursynth numpy 'vsview[recommended]' `
        awsmfunc vs-rekt vs-placebo vapoursynth-mvtools vapoursynth-znedi3
    Native 'installing VapourSynth'
    # A new Windows has no Visual C++ runtime, and its installer needs an administrator: put the files next to the programs.
    $runtime = 'vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'concrt140.dll'
    if ($runtime | Where-Object { -not (Test-Path (Join-Path $env:SystemRoot "System32\$_")) }) {
        & "$tools\bin\uv.exe" pip install -q --python $python --break-system-packages --link-mode copy msvc-runtime
        Native 'installing the Visual C++ runtime'
        foreach ($folder in $tools, "$tools\bin", "$tools\audio", "$tools\vsplugins\ffms2", "$(Split-Path $python)\Lib\site-packages\vapoursynth") {
            foreach ($file in Get-ChildItem (Split-Path $python) -File | Where-Object { $_.Name -match '^(vcruntime|msvcp|concrt)140.*\.dll$' }) {
                Copy-Item -LiteralPath $file.FullName $folder -Force
            }
        }
    }
    & $python -c 'import vapoursynth; vapoursynth.core.std'
    Native 'starting VapourSynth'
    $placebo = Get-ChildItem "$(Split-Path $python)\Lib\site-packages" -Recurse -File -Filter 'libvs_placebo*.dll' | Select-Object -First 1
    if ($placebo) { Copy-Item -LiteralPath $placebo.FullName "$tools\vsplugins\libvs_placebo.dll" -Force }

    Step 'Encoders (x264, x265)'
    Get-Asset 'Patman86/x264-Mod-by-Patman' 'x64-clang.*\.7z$' "$temp\x264.7z"
    Place (Expand "$temp\x264.7z") 'x264.exe' "$tools\bin\x264.exe"
    Get-Asset 'Patman86/x265-Mod-by-Patman' 'x64-avx2-clang.*\.7z$' "$temp\x265.7z"
    Place (Expand "$temp\x265.7z") 'x265.exe' "$tools\bin\x265.exe"

    Step 'Audio tools (deew, FFmpeg, FLAC)'
    Get-Asset 'pcrlnd/deew' '^deew\.exe$' "$tools\audio\deew.exe"
    Push-Location "$tools\audio"
    try {
        & .\deew.exe -np -gt
        if ($LASTEXITCODE -ne 0) { & .\deew.exe -np -gt }
    } finally { Pop-Location }
    # deew takes FFmpeg from a release that is not always there; the same builds have dated releases too.
    if (-not (Test-Path "$tools\audio\ffmpeg.exe") -or -not (Test-Path "$tools\audio\ffprobe.exe")) {
        Write-Output '   FFmpeg from its own page instead'
        Get-Asset 'BtbN/FFmpeg-Builds' '^ffmpeg-n(9|[1-9]\d)\..*win64-gpl-[\d.]+\.zip$' "$temp\ffmpeg.zip"
        $ffmpeg = Expand "$temp\ffmpeg.zip"
        foreach ($name in 'ffmpeg.exe', 'ffprobe.exe') { Place $ffmpeg $name "$tools\audio\$name" }
    }
    foreach ($name in 'ffmpeg.exe', 'ffprobe.exe', 'dee_shim.exe', 'truehdd.exe') {
        if (-not (Test-Path "$tools\audio\$name")) { throw "deew did not download $name" }
    }
    Get-Asset 'xiph/flac' 'win\.zip$' "$temp\flac.zip"
    $flac = Expand "$temp\flac.zip"
    Place $flac 'flac.exe' "$tools\audio\flac.exe" '\Win64\'
    Place $flac 'libFLAC.dll' "$tools\audio\libFLAC.dll" '\Win64\'
    if ($Dee) {
        $own = "$tools\audio\dee"
        if (-not (Test-Path $own)) { & cmd.exe /c mklink /J "$own" "$Dee" | Out-Null; Native 'linking DEE' }
    }

    Step 'FFMS2, Dolby Vision and HDR10+ tools'
    Get-Asset 'FFMS/ffms2' 'msvc\.7z$' "$temp\ffms2.7z"
    $ffms2 = Expand "$temp\ffms2.7z"
    foreach ($name in 'ffms2.dll', 'ffmsindex.exe') { Place $ffms2 $name "$tools\vsplugins\ffms2\$name" '\x64\' }
    Get-Asset 'quietvoid/dovi_tool' '^dovi_tool-.*x86_64-pc-windows-msvc\.zip$' "$temp\dovi.zip"
    Place (Expand "$temp\dovi.zip") 'dovi_tool.exe' "$tools\dovi_tool.exe"
    Get-Asset 'quietvoid/hdr10plus_tool' 'x86_64-pc-windows-msvc\.zip$' "$temp\hdr10plus.zip"
    Place (Expand "$temp\hdr10plus.zip") 'hdr10plus_tool.exe' "$tools\bin\hdr10plus_tool.exe"
    Get-Asset 'bbeny123/felbaker' 'win-x64-avx2\.zip$' "$temp\felbaker.zip"
    Place (Expand "$temp\felbaker.zip") '*felbaker*.dll' "$tools\felbaker\felbaker.dll"

    Step 'MKVToolNix'
    $mkv = Join-Path $env:ProgramFiles 'MKVToolNix'
    if (-not (Test-Path "$mkv\mkvmerge.exe")) {
        $mkv = "$tools\mkvtoolnix"
        if (-not (Test-Path "$mkv\mkvmerge.exe")) {
            Get-File 'https://mkvtoolnix.download/latest-release.json' "$temp\mkv.json"
            $version = ([IO.File]::ReadAllText("$temp\mkv.json") | ConvertFrom-Json).'mkvtoolnix-releases'.'latest-source'.version
            # The Windows files can follow a day after the announcement.
            & $curl -fsI --retry 3 -o NUL "https://mkvtoolnix.download/windows/releases/$version/mkvtoolnix-64-bit-$version.7z"
            if ($LASTEXITCODE -ne 0) { $version = '103.0' }
            $folder = "https://mkvtoolnix.download/windows/releases/$version"
            $name = "mkvtoolnix-64-bit-$version.7z"
            Write-Output "   $name"
            Get-File "$folder/$name" "$temp\mkv.7z"
            Get-File "$folder/sha256sums.txt" "$temp\mkv.txt"
            $line = [IO.File]::ReadAllLines("$temp\mkv.txt") | Where-Object { $_ -like "*$name" } | Select-Object -First 1
            if (-not $line -or (Get-FileHash -LiteralPath "$temp\mkv.7z" -Algorithm SHA256).Hash -ne ($line -split '\s+')[0]) { throw "the download of $name is damaged" }
            $found = Get-ChildItem (Expand "$temp\mkv.7z") -Recurse -File -Filter 'mkvmerge.exe' | Select-Object -First 1
            Copy-Item -LiteralPath $found.DirectoryName $mkv -Recurse
        }
    }

    Step 'Settings'
    $known = [ordered]@{}
    if (Test-Path "$tools\tool_paths.json") {
        ([IO.File]::ReadAllText("$tools\tool_paths.json") | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $known[$_.Name] = $_.Value }
    }
    $known['tools_dir'] = $tools
    $known['work_dir'] = $work
    $known['python'] = $python
    $known['vsview'] = Join-Path (Split-Path $python) 'Scripts\vsview.exe'
    $known['mkvtoolnix_bin'] = $mkv
    WriteText "$tools\tool_paths.json" (($known | ConvertTo-Json) + "`n")

    Step 'Trying every tool on a few seconds of picture and sound'
    $checks = 'x264', 'x265', 'vapoursynth', 'vsview', 'flac', 'truehdd', 'felbaker', 'ffms2', 'mkvtoolnix'
    if (Test-Path "$tools\audio\dee\dee_ddp_encoder.exe") { $checks += 'deew', 'dee_shim' }
    & $python -B "$tools\film.py" tool-check @checks
    if ($LASTEXITCODE -ne 0) { throw 'enKode is installed, but the tools marked FAILED do not work' }
    Write-Output 'Setup [################] 100%'
    Write-Output "Ready. Films go to $work"
} catch {
    Write-Output "ERROR: $($_.Exception.Message)"
    exit 1
} finally {
    if ($lock) { $lock.Close(); Remove-Item -LiteralPath "$tools\.setup-lock" -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
