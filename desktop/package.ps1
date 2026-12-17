<#
.SYNOPSIS
Builds a portable Windows release archive with the Node runtime bundled.

.DESCRIPTION
Stages the application exactly as the desktop shell expects it, adds node.exe,
and writes a versioned zip to the release directory. Run 'npm run build' and
desktop\build.cmd first (the release workflow does both).

.PARAMETER OutputDir
Directory for the zip. Defaults to <repository>\release.
#>
[CmdletBinding()]
param(
    [string]$OutputDir
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $OutputDir) {
    $OutputDir = Join-Path $root 'release'
}
$exe = Join-Path $PSScriptRoot 'Ju6ix Legion 1.0.exe'
$cli = Join-Path $root 'dist\src\cli.js'

if (-not (Test-Path $cli)) {
    throw "Build output missing: $cli. Run 'npm run build' first."
}
if (-not (Test-Path $exe)) {
    throw "Desktop shell missing: $exe. Run desktop\build.cmd first."
}

$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    throw 'Node.js is required to bundle the runtime.'
}

function Invoke-Robocopy([string]$Source, [string]$Destination) {
    & robocopy $Source $Destination /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) {
        throw "Could not copy $Source to $Destination (robocopy exit $LASTEXITCODE)."
    }
}

$package = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$product = 'Ju6ix Legion 1.0'
$stage = Join-Path ([System.IO.Path]::GetTempPath()) ('ju6ix-release-' + [guid]::NewGuid().ToString('N'))
$stageRoot = Join-Path $stage $product

try {
    $appDir = Join-Path $stageRoot 'app'
    New-Item -ItemType Directory -Path $appDir -Force | Out-Null

    Invoke-Robocopy (Join-Path $root 'dist') (Join-Path $appDir 'dist')
    Invoke-Robocopy (Join-Path $root 'web') (Join-Path $appDir 'web')

    # GPT-2 local worker (weights are downloaded on first use if missing).
    $gpt2Dir = Join-Path $appDir 'gpt2'
    New-Item -ItemType Directory -Path $gpt2Dir -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $root 'gpt2\worker.py') -Destination $gpt2Dir -Force

    $appPackage = [ordered]@{
        private = $true
        name = 'ju6ix-legion'
        version = $package.version
        type = 'module'
    } | ConvertTo-Json
    Set-Content -LiteralPath (Join-Path $appDir 'package.json') -Value $appPackage -Encoding ASCII

    Copy-Item -LiteralPath $exe -Destination $stageRoot -Force
    foreach ($name in @('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll')) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $stageRoot -Force
    }
    Copy-Item -LiteralPath (Join-Path $root 'web\ju6ix-legion-round.ico') -Destination (Join-Path $stageRoot 'icon.ico') -Force

    $runtimeDir = Join-Path $stageRoot 'runtime'
    New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
    Copy-Item -LiteralPath $nodeCommand.Source -Destination (Join-Path $runtimeDir 'node.exe') -Force

    $readme = @"
$product

Run "$product.exe" to start the application.
The first launch uses the workspace recorded in %USERPROFILE%\.ju6ix-legion\workspace.txt,
or your user profile. Change it from the app.

This is a portable build: Node.js is bundled, no installation is required.
Settings, sessions, and credentials stay in %USERPROFILE%\.ju6ix-legion.
"@
    Set-Content -LiteralPath (Join-Path $stageRoot 'README.txt') -Value $readme -Encoding ASCII

    New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
    $zip = Join-Path $OutputDir ("Ju6ix-Legion-" + $package.version + "-win-x64.zip")
    if (Test-Path $zip) {
        Remove-Item -LiteralPath $zip -Force
    }
    Compress-Archive -Path $stageRoot -DestinationPath $zip -CompressionLevel Optimal
    Write-Host "Created $zip"
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
}
