# Builds the web UI, bundles it into the Android shell, and (optionally) installs it on a box.
# Usage: .\build-android.ps1 [-Device 10.0.0.79:5555] [-SetDefault]
param(
    [string]$Device,
    [switch]$SetDefault
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$env:ANDROID_HOME = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:USERPROFILE\Android\Sdk" }

Push-Location $root
npm run build
if ($LASTEXITCODE) { throw 'npm run build failed' }
Pop-Location

# The Gradle Copy task never deletes, so a removed or renamed web asset (an old PNG, a superseded mp4)
# would stay bundled inside every later APK. Prune the generated bundle before each assemble.
Remove-Item -Recurse -Force "$root\android\app\build\generated\webassets" -ErrorAction SilentlyContinue

# assembleDebug re-signs app-debug.apk in place. Over a previously larger APK that rewrite leaves a
# multi-MB zero-filled hole (a 120 MB file reporting 8 MB of entries), so start from no file at all.
Remove-Item -Force "$root\android\app\build\outputs\apk\debug\app-debug.apk" -ErrorAction SilentlyContinue

Push-Location "$root\android"
.\gradlew.bat assembleDebug
if ($LASTEXITCODE) { throw 'gradle build failed' }
Pop-Location

$apk = "$root\android\app\build\outputs\apk\debug\app-debug.apk"
Write-Host "APK: $apk"

if ($Device) {
    adb -s $Device install -r $apk
    if ($SetDefault) { adb -s $Device shell cmd package set-home-activity com.hxxdy.launcher/.MainActivity }
}
