param([Parameter(Mandatory)][string]$Directory)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$aapt = Join-Path $env:ANDROID_HOME 'build-tools/35.0.0/aapt.exe'

function Test-PanelPackage([string]$Name, [string]$Package) {
    $apk = Join-Path $Directory $Name
    $info = & $aapt dump badging $apk
    if (!($info -like "package: name='$Package' versionCode='7' *")) {
        throw "$Name must update $Package to version 7 in place"
    }
    if (!($info -like "launchable-activity: name='dev.phoneboard.panel.MainActivity'*")) {
        throw "$Name has no USB-launchable Phone Board activity"
    }
    Write-Host "PASS: $Name updates $Package"
}

Test-PanelPackage 'PhoneBoard-debug.apk' 'dev.phoneboard.panel'
Test-PanelPackage 'PhoneBoard-PhoneBox-upgrade-debug.apk' 'dev.phonebox.panel'
