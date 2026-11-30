#requires -Version 5.1
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

function Invoke-Captured {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$WorkingDirectory
    )

    Push-Location -LiteralPath $WorkingDirectory
    try {
        $lines = & $FilePath @Arguments 2>&1
        $exitCode = $LASTEXITCODE
        $output = ($lines | ForEach-Object { $_.ToString() }) -join [Environment]::NewLine
        if ($exitCode -ne 0) {
            throw "$FilePath $($Arguments -join ' ') failed (exit $exitCode)." + [Environment]::NewLine + $output
        }
        return $output
    }
    finally {
        Pop-Location
    }
}

function Invoke-Visible {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$WorkingDirectory
    )

    Push-Location -LiteralPath $WorkingDirectory
    try {
        & $FilePath @Arguments
        $exitCode = $LASTEXITCODE
        if ($exitCode -ne 0) {
            throw "$FilePath $($Arguments -join ' ') failed (exit $exitCode)."
        }
    }
    finally {
        Pop-Location
    }
}

$tempRoot = $null
$failed = $false
$envNames = @('CODEXPRO_BUILD_REVISION', 'CODEXPRO_BUILD_CHANNEL', 'CODEXPRO_BUILD_TAG')
$oldEnv = @{}

try {
    $repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $cliPath = Join-Path $repoRoot 'scripts\codexpro.mjs'
    $node = (Get-Command node.exe -ErrorAction Stop).Source
    $git = (Get-Command git.exe -ErrorAction Stop).Source
    $npm = (Get-Command npm.cmd -ErrorAction Stop).Source

    if (-not (Test-Path -LiteralPath $cliPath)) {
        throw "CodexPro CLI was not found: $cliPath"
    }

    $package = Get-Content -LiteralPath (Join-Path $repoRoot 'package.json') -Raw | ConvertFrom-Json
    if ($package.name -ne 'codexpro-full') {
        throw "Unexpected package in $repoRoot : $($package.name)"
    }

    $branch = (Invoke-Captured $git @('-C', $repoRoot, 'branch', '--show-current') $repoRoot).Trim()
    $head = (Invoke-Captured $git @('-C', $repoRoot, 'rev-parse', 'HEAD') $repoRoot).Trim()
    if ($branch -ne 'main') {
        throw "Expected branch main; current branch is '$branch'."
    }

    # The activity-monitor implementation must be part of the committed snapshot.
    $requiredCommit = 'd89475415d1cba0b174b4dad3e2ec48ff61076cc'
    $null = Invoke-Captured $git @('-C', $repoRoot, 'merge-base', '--is-ancestor', $requiredCommit, $head) $repoRoot

    Write-Host "CodexPro source: $head"
    Write-Host "Target package:  $($package.name)@$($package.version)"
    Write-Host ''
    Write-Host 'Checking every saved workspace profile...'

    $profileCheckJs = @'
const { execFileSync } = require('node:child_process');
const cli = process.argv[1];
const profiles = JSON.parse(execFileSync(process.execPath, [cli, 'profiles', 'list', '--json'], { encoding: 'utf8' }));
if (!Array.isArray(profiles) || profiles.length === 0) {
  console.error('No saved CodexPro profiles were returned.');
  process.exit(2);
}
for (const profile of profiles) {
  try {
    const status = JSON.parse(execFileSync(process.execPath, [cli, 'status', '--json', '--root', profile.root], { encoding: 'utf8' }));
    console.log([status.state || 'unknown', status.runtime_pid || '', profile.root].join(String.fromCharCode(9)));
  } catch {
    console.log(['unverified', '', profile.root].join(String.fromCharCode(9)));
  }
}
'@
    $profileStatusText = Invoke-Captured $node @('-e', $profileCheckJs, $cliPath) $repoRoot
    $profileLines = @($profileStatusText -split "\r?\n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    if ($profileLines.Count -eq 0) {
        throw 'No saved CodexPro profile statuses were returned; refusing to assume that the installation is idle.'
    }

    $blocked = @()
    foreach ($line in $profileLines) {
        $parts = $line -split "`t", 3
        $state = [string]$parts[0]
        $runtimePid = if ($parts.Count -ge 2) { $parts[1] } else { '' }
        $profileRoot = if ($parts.Count -ge 3) { $parts[2] } else { '(unknown profile root)' }
        if ($state -eq 'stopped') {
            Write-Host "  STOPPED  $profileRoot"
        }
        else {
            $blocked += [pscustomobject]@{
                Root = $profileRoot
                State = if ($state) { $state } else { 'unknown' }
                RuntimePid = $runtimePid
            }
        }
    }

    if ($blocked.Count -gt 0) {
        Write-Host ''
        Write-Host 'Update cancelled. Stop these CodexPro instances yourself, then run this script again:'
        foreach ($item in $blocked) {
            Write-Host ("  {0} | state={1} | runtime PID={2}" -f $item.Root, $item.State, $item.RuntimePid)
        }
        throw 'At least one saved profile is running or could not be verified. Nothing was installed.'
    }

    $answer = Read-Host 'All profiles are stopped. Type INSTALL to update the global package'
    if ($answer -cne 'INSTALL') {
        Write-Host 'Cancelled. The global installation was not changed.'
        return
    }

    $tempRoot = Join-Path ([IO.Path]::GetTempPath()) ('codexpro-update-' + [guid]::NewGuid().ToString('N'))
    $sourceDir = Join-Path $tempRoot 'source'
    $packDir = Join-Path $tempRoot 'pack'
    $archivePath = Join-Path $tempRoot 'source.zip'
    New-Item -ItemType Directory -Path $sourceDir, $packDir -Force | Out-Null

    Write-Host ''
    Write-Host 'Preparing a clean build from the committed Git snapshot...'
    Invoke-Visible $git @('-C', $repoRoot, 'archive', '--format=zip', "--output=$archivePath", $head) $repoRoot
    Expand-Archive -LiteralPath $archivePath -DestinationPath $sourceDir -Force

    foreach ($name in $envNames) {
        $oldEnv[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
    }
    $env:CODEXPRO_BUILD_REVISION = $head
    $env:CODEXPRO_BUILD_CHANNEL = 'main'
    $env:CODEXPRO_BUILD_TAG = ''

    Write-Host ''
    Write-Host 'Installing build dependencies...'
    Invoke-Visible $npm @('ci', '--no-audit', '--no-fund') $sourceDir

    Write-Host ''
    Write-Host 'Building the installable package...'
    $packJson = Invoke-Captured $npm @('pack', '--json', '--silent', '--pack-destination', $packDir) $sourceDir
    $packItems = @($packJson | ConvertFrom-Json)
    if ($packItems.Count -ne 1 -or $packItems[0].name -ne $package.name -or $packItems[0].version -ne $package.version) {
        throw "npm pack returned an unexpected package description: $packJson"
    }

    $tarballPath = Join-Path $packDir ([string]$packItems[0].filename)
    if (-not (Test-Path -LiteralPath $tarballPath)) {
        throw "Packed archive was not created: $tarballPath"
    }

    Write-Host ''
    Write-Host 'Updating the global installation...'
    Invoke-Visible $npm @('install', '--global', '--force', '--no-audit', '--no-fund', $tarballPath) $sourceDir

    $globalRoot = (Invoke-Captured $npm @('root', '--global') $sourceDir).Trim()
    $installedRoot = Join-Path $globalRoot $package.name
    $installedManifest = Get-Content -LiteralPath (Join-Path $installedRoot 'package.json') -Raw | ConvertFrom-Json
    $metadataPath = Join-Path $installedRoot 'dist\build-metadata.json'
    $metadata = Get-Content -LiteralPath $metadataPath -Raw | ConvertFrom-Json
    if ($installedManifest.version -ne $package.version -or $metadata.revision -ne $head) {
        throw "Post-install verification failed. Expected version $($package.version), revision $head."
    }

    $versionOutput = (Invoke-Captured $node @((Join-Path $installedRoot 'scripts\codexpro.mjs'), '--version') $sourceDir).Trim()
    if ($versionOutput -ne $package.version) {
        throw "Installed CLI reports '$versionOutput', expected '$($package.version)'."
    }

    Write-Host ''
    Write-Host "SUCCESS: installed $($package.name)@$($package.version)"
    Write-Host "Build revision: $($metadata.revision)"
    Write-Host 'CodexPro was not started. Start your instances manually when you are ready.'
}
catch {
    Write-Host ("ERROR: " + $_.Exception.Message) -ForegroundColor Red
    $failed = $true
}
finally {
    foreach ($name in $envNames) {
        if ($oldEnv.ContainsKey($name)) {
            [Environment]::SetEnvironmentVariable($name, $oldEnv[$name], 'Process')
        }
    }
    if ($tempRoot -and (Test-Path -LiteralPath $tempRoot)) {
        Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}

if ($failed) {
    exit 1
}
