param([switch]$Local, [switch]$Publish, [string]$OutputDirectory)

if ($Local -and $Publish) { throw "Publish requires a release build." }

$ErrorActionPreference = 'Stop'
$version = '45.6.1'
$asset = "electron-v$version-win32-x64.zip"
$release = "https://github.com/electron/electron/releases/download/v$version"
$cache = Join-Path $PSScriptRoot 'dist'
$output = if ($OutputDirectory) { $OutputDirectory } else { $cache }
$runtime = Join-Path $cache 'electron.zip'
$checksums = Join-Path $cache 'electron-shasums.txt'
$name = if ($Local) { 'Ravible-Local' } else { 'Ravible' }
$archive = Join-Path $output "$name-Windows-x64.zip"
New-Item -ItemType Directory -Force -Path $cache, $output | Out-Null

if (!(Test-Path -LiteralPath $checksums)) {
    curl.exe -fLsS --retry 2 "$release/SHASUMS256.txt" -o $checksums
    if ($LASTEXITCODE -ne 0) { throw 'Electron checksum download failed.' }
}
if (!(Test-Path -LiteralPath $runtime)) {
    curl.exe -fLsS --retry 2 "$release/$asset" -o $runtime
    if ($LASTEXITCODE -ne 0) { throw 'Electron runtime download failed.' }
}
$checksum = Get-Content -LiteralPath $checksums | Where-Object { $_ -match "^[a-f0-9]{64}\s+\*?$([regex]::Escape($asset))$" }
if (!$checksum -or (Get-FileHash -LiteralPath $runtime).Hash -ne $checksum.Substring(0, 64)) {
    throw 'Electron runtime checksum mismatch.'
}

$stage = Join-Path $output ($name + '-' + [guid]::NewGuid().ToString('N'))
tar.exe -xf $runtime -C (New-Item -ItemType Directory -Path $stage).FullName
if ($LASTEXITCODE -ne 0) { throw 'Electron runtime extraction failed.' }
Rename-Item -LiteralPath (Join-Path $stage 'electron.exe') -NewName "$name.exe"
node (Join-Path $PSScriptRoot 'set-icon.cjs') (Join-Path $stage "$name.exe")
if ($LASTEXITCODE -ne 0) { throw 'Ravible executable icon update failed.' }
$appFiles = Join-Path $stage 'resources/app'
New-Item -ItemType Directory -Path $appFiles | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'main.cjs'), (Join-Path $PSScriptRoot 'local-audio.cjs'), (Join-Path $PSScriptRoot 'ravible-icon.png'), (Join-Path $PSScriptRoot 'audius.cjs') -Destination $appFiles
$manifest = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'package.json') | ConvertFrom-Json -AsHashtable
$manifest.Remove('devDependencies')
if ($Local) { $manifest['ravibleLocal'] = $true }
$manifest | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $appFiles 'package.json') -Encoding utf8
tar.exe -a -cf $archive -C $stage .
if ($LASTEXITCODE -ne 0) { throw "Ravible archive creation failed." }
if ($Publish) {
    $download = Join-Path $PSScriptRoot '../public/downloads/ravible-windows-x64.zip'
    Copy-Item -LiteralPath $archive -Destination $download
}
Get-Item -LiteralPath $archive
Get-Item -LiteralPath (Join-Path $stage "$name.exe")
