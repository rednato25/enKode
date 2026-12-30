<#
Puts the engine and setup.ps1 together for the installer of the app:  package.ps1 -Out app\src-tauri\setup
#>
param([Parameter(Mandatory = $true)][string]$Out)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (Test-Path $Out) { Remove-Item -LiteralPath $Out -Recurse -Force }
$tools = Join-Path $Out 'tools'
New-Item -ItemType Directory -Force $tools | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'setup.ps1'), (Join-Path $root 'downloads.sha256') $Out
foreach ($name in 'film.py', 'film.cmd', 'find-python.cmd', 'film_notify.py', 'compare_tool.py', 'compare-tool.ps1', 'tags-film.xml', 'tags-series.xml',
    'description_template.txt', 'engine', 'vs', '_engines', 'LICENSE') { Copy-Item (Join-Path $root $name) $tools -Recurse }
Get-ChildItem $tools -Recurse -Directory -Filter __pycache__ | Remove-Item -Recurse -Force
$version = (Get-Content (Join-Path $root 'app\package.json') -Raw | ConvertFrom-Json).version
$commit = git -C $root rev-parse HEAD
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path (Resolve-Path $tools) 'enkode-package.json'), "{`"version`": `"$version`", `"commit`": `"$commit`"}`n", $utf8)
[IO.File]::WriteAllText((Join-Path (Resolve-Path $tools) 'commit.txt'), "$commit`n", $utf8)
Write-Output "engine $version for the installer: $Out"
