[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Apk,
    [Parameter(Mandatory)][ValidateRange(1,2100000000)][int]$VersionCode,
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$VersionName
)
$ErrorActionPreference = 'Stop'
if (!$env:ANDROID_HOME) { throw 'Set ANDROID_HOME to the Android SDK directory.' }
$tools = Join-Path $env:ANDROID_HOME 'build-tools/35.0.0'
$file = (Get-Item -LiteralPath $Apk).FullName
$cert = '4be84d03ccdd64b33340d05b2f7f77528dbe96d3f756f0f378e4b9c163aaf2b4'
$key = '23326b0143bee868641dc9b9d2c682cdbbffac1556599541f8a2a02036586e2e'
$signers = & "$tools/apksigner.bat" verify --verbose --print-certs $file
if ($LASTEXITCODE -ne 0 -or
    $signers -notcontains 'Number of signers: 1' -or
    $signers -notcontains "Signer #1 certificate SHA-256 digest: $cert" -or
    $signers -notcontains "Signer #1 public key SHA-256 digest: $key") {
    throw 'Invalid signature or different signing identity from Anban 1.0.0.'
}
$info = & "$tools/aapt.exe" dump badging $file
$expected = "package: name='com.anban.health' versionCode='$VersionCode' versionName='$VersionName'"
if ($LASTEXITCODE -ne 0 -or !$info[0].StartsWith($expected)) {
    throw "Unexpected package or version. Expected $expected"
}
if ($info -contains 'application-debuggable' -or $info -notcontains "sdkVersion:'26'" -or
    $info -notcontains "targetSdkVersion:'35'") { throw 'Unexpected debug flag or SDK range.' }
$manifest = & "$tools/aapt.exe" dump xmltree $file AndroidManifest.xml
if ($LASTEXITCODE -ne 0 -or !($manifest -match 'E: queries') -or
    !($manifest -match 'android:scheme.*="market"') -or
    ($manifest -match 'REQUEST_INSTALL_PACKAGES|QUERY_ALL_PACKAGES|com\.anban\.health\.updates')) {
    throw 'Expected market query without broad package access or a direct installer.'
}
& "$tools/zipalign.exe" -c 4 $file
if ($LASTEXITCODE -ne 0) { throw 'APK alignment check failed.' }
[pscustomobject]@{
    Apk = $file
    VersionCode = $VersionCode
    VersionName = $VersionName
    CertificateSHA256 = $cert
    PublicKeySHA256 = $key
    SHA256 = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
}
