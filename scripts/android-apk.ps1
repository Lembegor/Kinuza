# Builds the Android APK and can put it on the connected tablet:
#   scripts\android-apk.ps1 [-Release] [-Install]
#
# `tauri android build` links the Rust library into the Gradle project with a symbolic link, which Windows refuses
# without Developer Mode. The library itself is built by then, so this script copies it and lets Gradle finish.
param([switch]$Release, [switch]$Install)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA "Android\Sdk" }
if (-not $env:NDK_HOME) {
    $ndk = Get-ChildItem (Join-Path $sdk "ndk") -Directory | Sort-Object { [version]$_.Name } | Select-Object -Last 1
    if (-not $ndk) { throw "Install the Android NDK with Android Studio's SDK Manager first." }
    $env:NDK_HOME = $ndk.FullName
}
# A folder of its own, so Android and desktop builds do not wait for each other.
$env:CARGO_TARGET_DIR = Join-Path $root "src-tauri\target\android"

$profileName = if ($Release) { "release" } else { "debug" }
$variant = if ($Release) { "Release" } else { "Debug" }
$project = Join-Path $root "src-tauri\gen\android"
$library = Join-Path $env:CARGO_TARGET_DIR "aarch64-linux-android\$profileName\libkinuza_lib.so"
$log = Join-Path ([System.IO.Path]::GetTempPath()) "kinuza-android-build.log"

Push-Location $root
try {
    $flags = @("tauri", "android", "build", "--apk", "--target", "aarch64", "--ci")
    if (-not $Release) { $flags += "--debug" }
    cmd /c "npx $($flags -join ' ') > `"$log`" 2>&1"
    if ($LASTEXITCODE -ne 0) {
        if (-not (Select-String -Path $log -Pattern "Creation symbolic link is not allowed" -Quiet)) {
            Get-Content $log -Tail 60
            throw "The Android build failed, the whole log is in $log"
        }
        $target = Join-Path $project "app\src\main\jniLibs\arm64-v8a"
        New-Item -ItemType Directory -Force -Path $target | Out-Null
        Copy-Item -Force $library $target
        Push-Location $project
        try {
            cmd /c ".\gradlew.bat --console=plain assembleArm64$variant -x rustBuildArm64$variant -PabiList=arm64-v8a -ParchList=arm64 -PtargetList=aarch64 >> `"$log`" 2>&1"
            if ($LASTEXITCODE -ne 0) {
                Get-Content $log -Tail 60
                throw "Gradle failed, the whole log is in $log"
            }
        } finally {
            Pop-Location
        }
    }
    $apk = Get-ChildItem (Join-Path $project "app\build\outputs\apk") -Recurse -Filter *.apk |
        Where-Object { $_.FullName -match $profileName } | Sort-Object LastWriteTime | Select-Object -Last 1
    if (-not $apk) { throw "The build finished without an APK." }
    Write-Host ("{0} ({1:N0} MB)" -f $apk.FullName, ($apk.Length / 1MB))
    if ($Install) {
        & (Join-Path $sdk "platform-tools\adb.exe") install -r $apk.FullName
        if ($LASTEXITCODE -ne 0) { throw "The tablet did not accept the APK." }
    }
} finally {
    Pop-Location
}
