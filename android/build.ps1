$ErrorActionPreference = 'Stop'
$android = $PSScriptRoot
$phonevr = Split-Path $android -Parent
$tools = Join-Path $phonevr 'tools'
$sdk = Join-Path $tools 'android-sdk'
$build = Join-Path $android 'build'
if (Test-Path $build) { Remove-Item $build -Recurse -Force }
New-Item -ItemType Directory -Force -Path $build | Out-Null

$jdkHome = Get-ChildItem $tools -Directory | Where-Object { $_.Name -like 'jdk-17*' } | Select-Object -First 1
if (-not $jdkHome) { throw 'JDK 17 non trovato in tools' }
$javac = Join-Path $jdkHome.FullName 'bin\javac.exe'
$keytool = Join-Path $jdkHome.FullName 'bin\keytool.exe'
$androidJar = Join-Path $sdk 'platforms\android-34\android.jar'
$buildTools = Get-ChildItem (Join-Path $sdk 'build-tools') -Directory | Sort-Object Name -Descending | Select-Object -First 1
if (-not $buildTools) { throw 'build-tools non trovati' }
$aapt = Join-Path $buildTools.FullName 'aapt.exe'
$d8 = Join-Path $buildTools.FullName 'd8.bat'
$zipalign = Join-Path $buildTools.FullName 'zipalign.exe'
$apksigner = Join-Path $buildTools.FullName 'apksigner.bat'

$classes = Join-Path $build 'classes'
New-Item -ItemType Directory -Force -Path $classes | Out-Null
& $javac --release 8 -encoding UTF-8 -classpath $androidJar -d $classes (Join-Path $android 'src\com\nexaseller\phonevr\MainActivity.java')
if ($LASTEXITCODE -ne 0) { throw 'javac fallito' }

$dexDir = Join-Path $build 'dex'
New-Item -ItemType Directory -Force -Path $dexDir | Out-Null
& $d8 --min-api 24 --output $dexDir (Join-Path $classes 'com\nexaseller\phonevr\MainActivity.class')
if ($LASTEXITCODE -ne 0) { throw 'd8 fallito' }

$unsigned = Join-Path $build 'unsigned.apk'
& $aapt package -f -M (Join-Path $android 'AndroidManifest.xml') -S (Join-Path $android 'res') -A (Join-Path $android 'assets') -I $androidJar -F $unsigned
if ($LASTEXITCODE -ne 0) { throw 'aapt fallito' }

Push-Location $dexDir
& $aapt add -f $unsigned classes.dex
Pop-Location
if ($LASTEXITCODE -ne 0) { throw 'aggiunta dex fallita' }

$aligned = Join-Path $build 'aligned.apk'
& $zipalign -f 4 $unsigned $aligned
if ($LASTEXITCODE -ne 0) { throw 'zipalign fallito' }

$ks = Join-Path $tools 'phonevr-debug.keystore'
if (-not (Test-Path $ks)) {
  & $keytool -genkeypair -keystore $ks -storepass android -keypass android -alias phonevr -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=Phone VR, O=NexaSeller, C=IT'
  if ($LASTEXITCODE -ne 0) { throw 'keytool fallito' }
}

$out = Join-Path $phonevr 'docs\phonevr.apk'
& $apksigner sign --ks $ks --ks-pass pass:android --key-pass pass:android --out $out $aligned
if ($LASTEXITCODE -ne 0) { throw 'firma fallita' }
Write-Host "APK pronto: $out"
