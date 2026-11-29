$ErrorActionPreference = 'Stop'
$dest = Join-Path $PSScriptRoot 'tools'
$adb = Join-Path $dest 'platform-tools\adb.exe'
if (Test-Path $adb) { exit 0 }

New-Item -ItemType Directory -Force -Path $dest | Out-Null
$zip = Join-Path $dest 'platform-tools.zip'
$url = 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip'
Write-Host 'Scarico gli strumenti USB di Android...'

$curl = Get-Command curl.exe -ErrorAction SilentlyContinue
if ($curl) {
  & curl.exe -L --fail --retry 2 -o $zip $url
  if ($LASTEXITCODE -ne 0) { throw "Download non riuscito ($LASTEXITCODE)" }
} else {
  Invoke-WebRequest -Uri $url -OutFile $zip
}

Expand-Archive -Path $zip -DestinationPath $dest -Force
Remove-Item $zip -Force
if (-not (Test-Path $adb)) { throw 'adb.exe non trovato dopo il download' }
Write-Host 'Strumenti USB pronti.'
