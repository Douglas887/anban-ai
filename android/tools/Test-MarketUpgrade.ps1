[CmdletBinding()]
param(
    [string]$Serial,
    [string]$ReleaseDir = "$PSScriptRoot/../../.local/releases",
    [switch]$PreflightOnly
)
$ErrorActionPreference = 'Stop'
$package = 'com.anban.health'
$adb = Join-Path $env:ANDROID_HOME 'platform-tools/adb.exe'
$base = Join-Path $ReleaseDir 'anban-1.1.0-2.apk'
$target = Join-Path $ReleaseDir 'anban-1.1.1-3.apk'
$null = & "$PSScriptRoot/Verify-MarketApk.ps1" -Apk $base -VersionName 1.1.0 -VersionCode 2
$null = & "$PSScriptRoot/Verify-MarketApk.ps1" -Apk $target -VersionName 1.1.1 -VersionCode 3
Write-Host 'PASS: both APKs match the release identity and expected versions.'
if ($PreflightOnly) { return }
if (!$Serial) { throw 'Specify -Serial for a dedicated Android test device (adb devices).' }

function Invoke-DeviceCommand([string[]]$Arguments) {
    $output = & $adb -s $Serial @Arguments
    if ($LASTEXITCODE -ne 0) { throw "adb failed: $output" }
    return ($output -join [Environment]::NewLine)
}
function Get-Installation {
    $listed = Invoke-DeviceCommand @('shell','pm','list','packages',$package)
    if ($listed -notmatch '(?m)^package:com\.anban\.health\r?$') { return $null }
    $dump = Invoke-DeviceCommand @('shell','dumpsys','package',$package)
    $version = [regex]::Match($dump, '\bversionCode=(\d+)').Groups[1].Value
    $uid = [regex]::Match($dump, '\b(?:appId|userId)=(\d+)').Groups[1].Value
    $first = [regex]::Match($dump, '\bfirstInstallTime=([^\r\n]+)').Groups[1].Value
    if (!$version -or !$uid -or !$first) { throw 'Cannot verify installed package metadata.' }
    [pscustomobject]@{ Code = [int]$version; Uid = $uid; FirstInstall = $first.Trim() }
}
function Install-TestVersion([string]$File, [int]$Code, $Before) {
    $status = Invoke-DeviceCommand @('install','-r',$File)
    if ($status -notmatch 'Success') { throw "Install stopped. Do not uninstall. $status" }
    $after = Get-Installation
    if (!$after -or $after.Code -ne $Code) { throw "Expected version code $Code." }
    if ($Before -and ($Before.Uid -ne $after.Uid -or $Before.FirstInstall -ne $after.FirstInstall)) {
        throw 'Unexpected change of package identity or first install time.'
    }
    Write-Host "PASS: installed version code $Code."
    return $after
}
function Confirm-DeviceState([string]$Prompt) {
    $launch = Invoke-DeviceCommand @('shell','am','start','-W','-n',"$package/com.anban.app.MainActivity")
    if ($launch -notmatch 'Status: ok') { throw "App launch failed: $launch" }
    if ((Read-Host "$Prompt Type PASS only if verified on the phone") -cne 'PASS') {
        throw 'Stopped. Manual checks incomplete. No user data was cleared.'
    }
}
if ((Invoke-DeviceCommand @('get-state')) -ne 'device') { throw 'Device not ready.' }
if ((Invoke-DeviceCommand @('shell','am','get-current-user')) -ne '0') {
    throw 'Use the main user on a test device.'
}
$initial = Get-Installation
if ($initial -and $initial.Code -notin 1,2) { throw 'Expected a clean test phone, version 1 or version 2. No downgrade.' }
if ($initial -and $initial.Code -eq 1) {
    Confirm-DeviceState '1.0.0: log in with a test account and note one saved record.'
}
$baseline = $initial
if (!$initial -or $initial.Code -eq 1) {
    $baseline = Install-TestVersion $base 2 $initial
}
if ($initial -and $initial.Code -eq 1) {
    Confirm-DeviceState '1.1.0: verify the same login and record without signing in again.'
} else {
    Confirm-DeviceState '1.1.0: log in with a test account and note one saved record.'
}
$null = Install-TestVersion $target 3 $baseline
Confirm-DeviceState '1.1.1: verify the same login and record without signing in again. Check About and open the store.'
Write-Host 'PASS: upgrade metadata verified. Login, saved record and store navigation confirmed by tester.'
