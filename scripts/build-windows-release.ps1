param(
  [string]$RuntimeDirectory = ""
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$buildRoot = Join-Path $repoRoot "build\windows-release"
$stageRoot = Join-Path $buildRoot "stage"
$packageRoot = Join-Path $stageRoot "ClinicLab"
$outputRoot = Join-Path $repoRoot "dist"
$zipPath = Join-Path $outputRoot "ClinicLab-Windows-x64.zip"
$checksums = Join-Path $outputRoot "SHA256SUMS.txt"

function Assert-InRepository([string]$Path) {
  $full = [System.IO.Path]::GetFullPath($Path)
  $prefix = [System.IO.Path]::GetFullPath($repoRoot) + [System.IO.Path]::DirectorySeparatorChar
  if (-not $full.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to modify a path outside the repository: $full"
  }
}

Assert-InRepository $buildRoot
Assert-InRepository $outputRoot

if (Test-Path -LiteralPath $buildRoot) {
  Remove-Item -LiteralPath $buildRoot -Recurse -Force
}
New-Item -ItemType Directory -Path $packageRoot -Force | Out-Null
New-Item -ItemType Directory -Path $outputRoot -Force | Out-Null

$sourceFiles = & git -C $repoRoot -c core.quotepath=false ls-files --cached --others --exclude-standard
if ($LASTEXITCODE -ne 0) { throw "git ls-files failed" }
foreach ($relative in $sourceFiles) {
  $source = Join-Path $repoRoot $relative
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { continue }
  $destination = Join-Path $packageRoot $relative
  New-Item -ItemType Directory -Path (Split-Path $destination -Parent) -Force | Out-Null
  Copy-Item -LiteralPath $source -Destination $destination -Force
}

$sourceRuntime = if ($RuntimeDirectory) {
  (Resolve-Path -LiteralPath $RuntimeDirectory).Path
} else {
  Join-Path $repoRoot "runtime"
}
$sourceModules = Join-Path $sourceRuntime "node_modules"
if (-not (Test-Path -LiteralPath $sourceModules)) {
  throw "Runtime node_modules is missing. Run npm ci --prefix runtime first."
}

$winRuntime = Join-Path $packageRoot "win-runtime"
New-Item -ItemType Directory -Path $winRuntime -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $repoRoot "runtime\package.json") -Destination $winRuntime
Copy-Item -LiteralPath (Join-Path $repoRoot "runtime\package-lock.json") -Destination $winRuntime
Copy-Item -LiteralPath $sourceModules -Destination (Join-Path $winRuntime "node_modules") -Recurse

$required = @(
  "Start-Windows.cmd",
  "Prepare-Voice.cmd",
  "先读我.txt",
  "package.json",
  "index.js",
  "plugin\desktop.cjs",
  "plugin\panel\index.html",
  "simulator\index.html",
  "win-runtime\node_modules\electron\dist\electron.exe",
  "win-runtime\node_modules\sherpa-onnx-node\package.json",
  "win-runtime\node_modules\sherpa-onnx-win-x64\package.json"
)
foreach ($relative in $required) {
  if (-not (Test-Path -LiteralPath (Join-Path $packageRoot $relative))) {
    throw "Required release file is missing: $relative"
  }
}

$forbidden = @(
  ".env",
  "settings.json",
  "secrets.json",
  "models",
  "recordings",
  "books",
  ".venv",
  "node_modules"
)
foreach ($relative in $forbidden) {
  $hits = Get-ChildItem -LiteralPath $packageRoot -Force -Recurse -ErrorAction SilentlyContinue |
    Where-Object {
      $itemRelative = $_.FullName.Substring($packageRoot.Length + 1)
      ($_.Name -eq $relative -or ($relative -eq ".env" -and $_.Name -like ".env.*")) -and
      $itemRelative -notmatch "^win-runtime\\" -and
      $itemRelative -notmatch "^runtime\\"
    }
  if ($hits) {
    $hits | ForEach-Object { Write-Host "Excluding generated/private path: $($_.FullName)" }
    $hits | Sort-Object { $_.FullName.Length } -Descending |
      Where-Object { Test-Path -LiteralPath $_.FullName } |
      ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }
  }
}

$electronFile = Get-Item -LiteralPath (Join-Path $winRuntime "node_modules\electron\dist\electron.exe")
if (-not ($electronFile.VersionInfo.ProductVersion -match "^\d+\.\d+\.\d+")) {
  throw "Packaged Electron executable has unexpected version metadata"
}

if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
$sevenZip = Get-Command 7z.exe -ErrorAction SilentlyContinue
if (-not $sevenZip -and (Test-Path -LiteralPath "${env:ProgramFiles}\7-Zip\7z.exe")) {
  $sevenZip = Get-Item -LiteralPath "${env:ProgramFiles}\7-Zip\7z.exe"
}
if ($sevenZip) {
  $sevenZipPath = if ($sevenZip.Source) { $sevenZip.Source } else { $sevenZip.FullName }
  & $sevenZipPath a -tzip -mx=9 $zipPath (Join-Path $stageRoot "ClinicLab") | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "7-Zip archive creation failed" }
} else {
  Compress-Archive -LiteralPath $packageRoot -DestinationPath $zipPath -CompressionLevel Optimal
}

$hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  ClinicLab-Windows-x64.zip" | Set-Content -LiteralPath $checksums -Encoding utf8NoBOM

$size = (Get-Item -LiteralPath $zipPath).Length
if ($size -lt 100MB) { throw "Release ZIP is unexpectedly small: $size bytes" }
Write-Host "Created $zipPath ($size bytes)"
Write-Host "SHA256 $hash"
