# Run with PowerShell 7 from the repository. No global environment changes.
param([switch]$Offline,[switch]$SkipTests)
$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $true
Set-Location -LiteralPath $PSScriptRoot
$local = Join-Path $PSScriptRoot '.tools'
if (Test-Path "$local\cargo\bin\cargo.exe") {
    $env:CARGO_HOME="$local\cargo"
    $env:RUSTUP_HOME="$local\rustup"
    $env:Path="$env:CARGO_HOME\bin;$env:Path"
}
if (Test-Path "$local\sdk\platforms\android-35") { $env:ANDROID_HOME="$local\sdk" }
if (!$env:JAVA_HOME -and (Test-Path 'C:\Program Files\Java\jdk-21')) { $env:JAVA_HOME='C:\Program Files\Java\jdk-21' }
if ($env:JAVA_HOME) { $env:Path="$env:JAVA_HOME\bin;$env:Path" }
$env:GRADLE_USER_HOME="$local\gradle"
$env:ANDROID_USER_HOME="$local\android"
$target = "x86_64-pc-windows-gnullvm"
$llvm = Get-ChildItem $local -Directory -Filter "llvm-mingw-*-ucrt-x86_64" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($llvm) {
    $bin = Join-Path $llvm.FullName "bin"
    $env:CC_x86_64_pc_windows_gnullvm="$bin\x86_64-w64-mingw32-clang.exe"
    $env:AR_x86_64_pc_windows_gnullvm="$bin\llvm-ar.exe"
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER=$env:CC_x86_64_pc_windows_gnullvm
}
$gradle = if (Test-Path "$local\gradle-8.11.1\bin\gradle.bat") { "$local\gradle-8.11.1\bin\gradle.bat" } else { "$PSScriptRoot\android\gradlew.bat" }
$options = @()
if ($Offline) { $options += '--offline' }
else {
    npm.cmd ci --prefix web --no-fund --no-audit
    if (!$SkipTests) { npm.cmd ci --prefix tests --ignore-scripts --no-fund --no-audit }
}
npm.cmd run build --prefix web
cargo build --release --locked --target $target @options
$env:PHONEBOARD_EXE = "$PSScriptRoot\target\$target\release\phoneboard.exe"
$gradleTasks = @(':app:assembleDebug')
if (!$SkipTests) { $gradleTasks += ':app:testBoardDebugUnitTest' }
& $gradle -p android @gradleTasks @options
if (!$SkipTests) {
    npm.cmd test --prefix web
    cargo test --locked --release --target $target @options
    node tests/smoke.mjs
    node tests/smoke.mjs --delivery
    node tests/smoke.mjs --live
}
$out = 'out\0.9'
New-Item -ItemType Directory -Path $out -Force | Out-Null
Copy-Item -LiteralPath $env:PHONEBOARD_EXE -Destination "$out\PhoneBoard.exe"
Copy-Item -LiteralPath android\app\build\outputs\apk\board\debug\app-board-debug.apk -Destination "$out\PhoneBoard-debug.apk"
Copy-Item -LiteralPath android\app\build\outputs\apk\upgrade\debug\app-upgrade-debug.apk -Destination "$out\PhoneBoard-PhoneBox-upgrade-debug.apk"
if (!$SkipTests) { & .\tests\panel-apks.ps1 $out }
Copy-Item -LiteralPath README.md -Destination "$out\README.md"
$checksums = Get-FileHash "$out\PhoneBoard.exe","$out\PhoneBoard-debug.apk","$out\PhoneBoard-PhoneBox-upgrade-debug.apk"
$checksums | ForEach-Object { "$($_.Hash.ToLowerInvariant())  $([IO.Path]::GetFileName($_.Path))" } |
    Set-Content -Encoding ascii "$out\SHA256SUMS.txt"
$checksums
