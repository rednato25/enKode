<#
Build a release of enKode from dev.

  scripts\release.ps1 -Version 0.9.1             check, bump, build, hash
  scripts\release.ps1 -Version 0.9.1 -Publish    also tag, push and publish on GitHub

Output: app\dist-release\<version>\ (not in git).
#>
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [string]$Python = (Get-ChildItem "$env:LOCALAPPDATA\Python\pythoncore-3.*-64\python.exe" | Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName),
    [switch]$SkipSelftest,
    [switch]$Publish
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$app = Join-Path $root 'app'
$env:CARGO_TARGET_DIR = Join-Path $app 'src-tauri\target'

# The compiler writes source paths into the program. Shorten them, so it does not name the user or the folders of this PC.
$cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $HOME '.cargo' }
$rustup = if ($env:RUSTUP_HOME) { $env:RUSTUP_HOME } else { Join-Path $HOME '.rustup' }
$env:CARGO_ENCODED_RUSTFLAGS = @(
    "--remap-path-prefix=$cargoHome=cargo", "--remap-path-prefix=$rustup=rustup", "--remap-path-prefix=$root=enkode",
    '-Clink-arg=/PDBALTPATH:%_PDB%') -join [char]0x1f

$env:ENKODE_GROUPS = 'none'      # the tests use the built-in release groups, not yours

function Step($name, [scriptblock]$run) {
    Write-Host "== $name" -ForegroundColor Cyan
    $global:LASTEXITCODE = 0
    & $run
    if ($LASTEXITCODE) { throw "$name failed ($LASTEXITCODE)" }
}
function Set-Version($file, $pattern) {
    $path = Join-Path $app $file
    $text = [IO.File]::ReadAllText($path)
    $new = [regex]::Replace($text, $pattern, "`${1}$Version")
    if ($new -notmatch [regex]::Escape($Version)) { throw "No version found in $file" }
    [IO.File]::WriteAllText($path, $new)
}

if ((git -C $root branch --show-current) -ne 'dev') { throw 'Releases are built from dev.' }
if (git -C $root status --porcelain) { throw 'Commit your changes first.' }
$head = git -C $root rev-parse HEAD
$log = [IO.File]::ReadAllText((Join-Path $app 'CHANGELOG.md'))
$notes = [regex]::Match($log, "(?ms)^## $([regex]::Escape($Version)) .*?(?=^## |\z)").Value
if (-not $notes) { throw "CHANGELOG.md has no entry for $Version" }

Set-Version 'package.json' '("version": ")\d+\.\d+\.\d+'
Set-Version 'src-tauri\tauri.conf.json' '("version": ")\d+\.\d+\.\d+'
Set-Version 'package-lock.json' '("name": "enkode",\s*"version": ")\d+\.\d+\.\d+'
Set-Version 'src-tauri\Cargo.toml' '(name = "enkode"\s*version = ")\d+\.\d+\.\d+'
Set-Version 'src-tauri\Cargo.lock' '(name = "enkode"\s*version = ")\d+\.\d+\.\d+'

Push-Location $app
try {
    Step 'Type check' { npm run typecheck }
    Step 'App tests' { npm test }
    Step 'Shell tests' { cargo test --lib --locked --manifest-path src-tauri/Cargo.toml }
    Step 'Engine tests' { Push-Location $root; try { & $Python -B -m unittest discover -s tests -p 'test_*.py' } finally { Pop-Location } }
    if (-not $SkipSelftest) { Step 'Engine selftest' { & $Python -B (Join-Path $root 'film.py') selftest } }
    Step 'Engine for the installer' { & (Join-Path $root 'windows\package.ps1') -Out (Join-Path $app 'src-tauri\setup') }
    Step 'Build' { npm run tauri build -- --config src-tauri/tauri.bundle.json }
} finally { Pop-Location }
if ((git -C $root rev-parse HEAD) -ne $head) { throw 'dev changed during the build. Run it again.' }

$out = Join-Path $app "dist-release\$Version"
New-Item -ItemType Directory -Force $out | Out-Null
$built = Join-Path $env:CARGO_TARGET_DIR 'release'
$files = "bundle\nsis\enKode_${Version}_x64-setup.exe", "bundle\msi\enKode_${Version}_x64_en-US.msi", 'enkode.exe'
foreach ($file in $files) { Copy-Item (Join-Path $built $file) $out -Force }
$program = [IO.File]::ReadAllBytes((Join-Path $out 'enkode.exe'))
foreach ($text in [Text.Encoding]::ASCII.GetString($program), [Text.Encoding]::Unicode.GetString($program)) {
    foreach ($private in $HOME, "\$env:USERNAME\", $root) {
        if ($text.IndexOf($private, [StringComparison]::OrdinalIgnoreCase) -ge 0) { throw "enkode.exe contains '$private'" }
    }
}
$sums = foreach ($file in $files) {
    $name = Split-Path $file -Leaf
    "$((Get-FileHash (Join-Path $out $name) -Algorithm SHA256).Hash.ToLower())  $name"
}
[IO.File]::WriteAllText((Join-Path $out 'SHA256SUMS.txt'), ($sums -join "`r`n") + "`r`n")
[IO.File]::WriteAllText((Join-Path $out 'NOTES.md'), $notes)
if (git -C $root status --porcelain) { git -C $root commit -qam "release: enKode $Version" }
Write-Host "Built: $out" -ForegroundColor Green

if (-not $Publish) { Write-Host 'Not published. Run again with -Publish to push and create the GitHub release.'; return }
Step 'Tag' { git -C $root tag -a "v$Version" -m "enKode $Version" }
Step 'Push' { git -C $root push github dev "v$Version" }
Step 'Draft release' { gh release create "v$Version" --repo rednato25/enKode --draft --title "enKode $Version" --notes-file (Join-Path $out 'NOTES.md') (Get-ChildItem $out -Exclude NOTES.md).FullName }
$check = Join-Path ([IO.Path]::GetTempPath()) "enkode-release-$Version"
Step 'Verify upload' { gh release download "v$Version" --repo rednato25/enKode --dir $check --clobber }
foreach ($line in $sums) {
    $hash, $name = $line -split '  ', 2
    if ((Get-FileHash (Join-Path $check $name) -Algorithm SHA256).Hash -ne $hash) { throw "Uploaded $name differs" }
}
Step 'Publish' { gh release edit "v$Version" --repo rednato25/enKode --draft=false }
