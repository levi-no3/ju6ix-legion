<#
.SYNOPSIS
Builds and installs Ju6ix Legion 1.0 for the current Windows user.

.DESCRIPTION
Runs the TypeScript build, builds the WebView2 desktop shell, copies the
application into a per-user programs directory, bundles the Node runtime, and
registers a Start Menu shortcut and an uninstaller.

.PARAMETER TargetDir
Install destination. Defaults to %LOCALAPPDATA%\Programs\Ju6ix Legion 1.0.

.PARAMETER SkipBuild
Use the existing dist/ output instead of running npm ci and npm run build.

.PARAMETER NoShortcut
Do not create a Start Menu shortcut.

.PARAMETER NoLaunch
Do not start the application after installing.

.EXAMPLE
.\desktop\install.ps1

.EXAMPLE
.\desktop\install.ps1 -TargetDir "$env:TEMP\Ju6ixLegion" -SkipBuild -NoShortcut -NoLaunch
#>
[CmdletBinding()]
param(
    [string]$TargetDir = (Join-Path $env:LOCALAPPDATA 'Programs\Ju6ix Legion 1.0'),
    [switch]$SkipBuild,
    [switch]$NoShortcut,
    [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

function Assert-LastExitCode([string]$What) {
    if ($LASTEXITCODE -ne 0) {
        throw "$What failed with exit code $LASTEXITCODE."
    }
}

function Invoke-Robocopy([string]$Source, [string]$Destination) {
    & robocopy $Source $Destination /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) {
        throw "Could not copy $Source to $Destination (robocopy exit $LASTEXITCODE)."
    }
}

Write-Host 'Ju6ix Legion 1.0 installer'
Write-Host "Repository: $root"
Write-Host "Install:    $TargetDir"

if (-not $SkipBuild) {
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $nodeCommand) {
        throw 'Node.js 20.3 or newer is required to build. Install it from https://nodejs.org/ and run this installer again.'
    }
    $nodeVersion = (& $nodeCommand.Source --version).TrimStart('v')
    if ([version]$nodeVersion -lt [version]'20.3') {
        throw "Node.js $nodeVersion is too old. Version 20.3 or newer is required."
    }

    $npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
    $npm = if ($npmCommand) { $npmCommand.Source } else { 'npm' }

    Push-Location $root
    try {
        Write-Host 'Installing build dependencies...'
        & $npm ci
        Assert-LastExitCode 'npm ci'
        Write-Host 'Building the application...'
        & $npm run build
        Assert-LastExitCode 'npm run build'
    } finally {
        Pop-Location
    }
}

$cli = Join-Path $root 'dist\src\cli.js'
if (-not (Test-Path $cli)) {
    throw "Build output missing: $cli. Run 'npm run build' first."
}

$desktopExe = Join-Path $PSScriptRoot 'Ju6ix Legion 1.0.exe'
if (-not (Test-Path $desktopExe)) {
    Write-Host 'Building the desktop shell...'
    & (Join-Path $PSScriptRoot 'build.cmd')
    Assert-LastExitCode 'desktop build'
    if (-not (Test-Path $desktopExe)) {
        throw 'The desktop shell did not build.'
    }
}

# Stop a running copy that this installer is replacing.
try {
    $pattern = $TargetDir.TrimEnd('\') + '\*'
    Get-CimInstance Win32_Process -Filter "Name = 'Ju6ix Legion 1.0.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -like $pattern } |
        ForEach-Object {
            Write-Host "Stopping running app (PID $($_.ProcessId))..."
            & taskkill /PID $_.ProcessId /T /F | Out-Null
        }
} catch {
    Write-Warning "Could not stop a running copy automatically: $($_.Exception.Message)"
}

New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
$appDir = Join-Path $TargetDir 'app'
New-Item -ItemType Directory -Path $appDir -Force | Out-Null

Write-Host 'Copying application files...'
Invoke-Robocopy (Join-Path $root 'dist') (Join-Path $appDir 'dist')
Invoke-Robocopy (Join-Path $root 'web') (Join-Path $appDir 'web')

# GPT-2 local worker (model weights stay in the repo's gpt2/model folder;
# the worker falls back to the "gpt2" Hugging Face download if missing).
$gpt2Dir = Join-Path $appDir 'gpt2'
New-Item -ItemType Directory -Path $gpt2Dir -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $root 'gpt2\worker.py') -Destination $gpt2Dir -Force

$package = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$appPackage = [ordered]@{
    private = $true
    name = 'ju6ix-legion'
    version = $package.version
    type = 'module'
} | ConvertTo-Json
Set-Content -LiteralPath (Join-Path $appDir 'package.json') -Value $appPackage -Encoding ASCII

Copy-Item -LiteralPath $desktopExe -Destination $TargetDir -Force
foreach ($name in @('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $TargetDir -Force
}
Copy-Item -LiteralPath (Join-Path $root 'web\ju6ix-legion-round.ico') -Destination (Join-Path $TargetDir 'icon.ico') -Force

$runtimeDir = Join-Path $TargetDir 'runtime'
New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
$bundledNode = Join-Path $runtimeDir 'node.exe'
$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
    throw 'Node.js is required to bundle the runtime.'
}
if ($nodeCommand.Source -ne $bundledNode) {
    Copy-Item -LiteralPath $nodeCommand.Source -Destination $bundledNode -Force
}

# Uninstaller: wait for the app to exit, then remove shortcuts, registration, and files.
$installLiteral = $TargetDir.Replace("'", "''")
$uninstall = @'
@echo off
taskkill /IM "Ju6ix Legion 1.0.exe" /F /T >nul 2>&1
cd /d "%TEMP%"
start "" powershell.exe -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; $install = '__INSTALL__'; $desktop = [Environment]::GetFolderPath('Desktop'); $startMenu = [Environment]::GetFolderPath('Programs'); Remove-Item -LiteralPath (Join-Path $desktop 'Ju6ix Legion 1.0.lnk') -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath (Join-Path $startMenu 'Ju6ix Legion 1.0.lnk') -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Ju6ixLegion1' -Recurse -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $install -Recurse -Force -ErrorAction SilentlyContinue"
exit /b 0
'@
Set-Content -LiteralPath (Join-Path $TargetDir 'Uninstall.cmd') -Value $uninstall.Replace('__INSTALL__', $installLiteral) -Encoding ASCII

if (-not $NoShortcut) {
    $shortcutPath = Join-Path ([Environment]::GetFolderPath('Programs')) 'Ju6ix Legion 1.0.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = Join-Path $TargetDir 'Ju6ix Legion 1.0.exe'
    $shortcut.WorkingDirectory = $TargetDir
    $shortcut.IconLocation = Join-Path $TargetDir 'icon.ico'
    $shortcut.Save()
    Write-Host "Created shortcut: $shortcutPath"
}

$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Ju6ixLegion1'
New-Item -Path $uninstallKey -Force | Out-Null
New-ItemProperty -Path $uninstallKey -Name DisplayName -Value 'Ju6ix Legion 1.0' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $uninstallKey -Name DisplayVersion -Value $package.version -PropertyType String -Force | Out-Null
New-ItemProperty -Path $uninstallKey -Name Publisher -Value 'Ju6ix' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $uninstallKey -Name InstallLocation -Value $TargetDir -PropertyType String -Force | Out-Null
New-ItemProperty -Path $uninstallKey -Name DisplayIcon -Value (Join-Path $TargetDir 'Ju6ix Legion 1.0.exe') -PropertyType String -Force | Out-Null
New-ItemProperty -Path $uninstallKey -Name UninstallString -Value ('"' + (Join-Path $TargetDir 'Uninstall.cmd') + '"') -PropertyType String -Force | Out-Null
New-ItemProperty -Path $uninstallKey -Name NoModify -Value 1 -PropertyType DWord -Force | Out-Null
New-ItemProperty -Path $uninstallKey -Name NoRepair -Value 1 -PropertyType DWord -Force | Out-Null

Write-Host ''
Write-Host "Installed Ju6ix Legion $($package.version) to $TargetDir"
if ($NoLaunch) {
    Write-Host 'Launch it from the Start Menu when ready.'
} else {
    Write-Host 'Starting Ju6ix Legion...'
    Start-Process -FilePath (Join-Path $TargetDir 'Ju6ix Legion 1.0.exe')
}
