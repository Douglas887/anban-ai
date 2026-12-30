[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateRange(2,2100000000)][int]$VersionCode,
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$VersionName,
    [switch]$Offline
)
$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $flags = @('--console=plain', ':app:assembleLiveRelease', '-PanbanDirectUpdates=false',
               '-PanbanApi=https://api.anbanhealth.top', "-PanbanVersionCode=$VersionCode",
               "-PanbanVersionName=$VersionName")
    if ($Offline) { $flags += '--offline' }
    & .\gradlew.bat @flags
    if ($LASTEXITCODE -ne 0) { throw 'Gradle failed.' }
    $config = Get-Content -LiteralPath 'app/build/generated/source/buildConfig/live/release/com/anban/app/BuildConfig.java' -Raw
    if (!$config.Contains('DIRECT_UPDATES = false;') -or
        !$config.Contains('API = "https://api.anbanhealth.top";')) {
        throw 'Unexpected release configuration.'
    }
    $apk = 'app/build/outputs/apk/live/release/app-live-release.apk'
    $result = & "$PSScriptRoot/Verify-MarketApk.ps1" -Apk $apk -VersionCode $VersionCode -VersionName $VersionName
    $dir = New-Item -ItemType Directory -Force -Path '../.local/releases'
    $name = "anban-$VersionName-$VersionCode.apk"
    $dest = Join-Path $dir.FullName $name
    $conflicting = Get-ChildItem -LiteralPath $dir.FullName -Filter "anban-*-$VersionCode.apk" |
        Where-Object Name -ne $name
    if ($conflicting) { throw 'This version code is already archived with another version name.' }
    if (!(Test-Path -LiteralPath $dest)) { [IO.File]::Copy($result.Apk, $dest, $false) }
    if ((Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash -ne $result.SHA256) {
        throw "Archive conflict. Choose a higher version code. Kept $dest unchanged."
    }
    Set-Content -LiteralPath "$dest.sha256" -Value "$($result.SHA256)  $name" -Encoding ascii
    $result.Apk = $dest
    $result
} finally {
    Pop-Location
}
