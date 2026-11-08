[CmdletBinding()]
param(
  [string]$ProjectRoot,
  [string]$Root,
  [string]$ItemsFile,
  [string]$Checker,
  [string]$Utf8Script,
  [string]$RuntimeScript,
  [string]$Report
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $ProjectRoot) { $ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path }
if (-not $Root) { $Root = Join-Path $ProjectRoot '正在制作\Check' }
if (-not $ItemsFile) { $ItemsFile = Join-Path $ProjectRoot 'tmp\repair-items.json' }
if (-not $Checker) { $Checker = Join-Path $ProjectRoot 'tools\Test-GamePackage.ps1' }
if (-not $Utf8Script) { $Utf8Script = Join-Path $PSScriptRoot 'check-utf8-garbled.cjs' }
if (-not $RuntimeScript) { $RuntimeScript = Join-Path $PSScriptRoot 'run-file-runtime-audit.cjs' }
if (-not $Report) { $Report = Join-Path $ProjectRoot 'tmp\repair-check-results.json' }

$Root = [IO.Path]::GetFullPath($Root).TrimEnd('\')
$ItemsFile = [IO.Path]::GetFullPath($ItemsFile)
$Checker = [IO.Path]::GetFullPath($Checker)
$Utf8Script = [IO.Path]::GetFullPath($Utf8Script)
$RuntimeScript = [IO.Path]::GetFullPath($RuntimeScript)
$Report = [IO.Path]::GetFullPath($Report)
$node = (Get-Command node.exe -ErrorAction Stop).Source
$items = @(Get-Content -LiteralPath $ItemsFile -Raw -Encoding UTF8 | ConvertFrom-Json)
$outDir = Join-Path (Split-Path -Parent $Report) 'repair-check-details'
New-Item -ItemType Directory -Path $outDir -Force | Out-Null
$results = New-Object Collections.Generic.List[object]

foreach ($item in $items) {
  $game = [string]$item.game
  $gameRoot = Join-Path $Root $game
  $safe = $game -replace '[^A-Za-z0-9-]', '_'
  $staticOut = Join-Path $outDir "$safe.static.json"
  $utf8Out = Join-Path $outDir "$safe.utf8.json"
  $runtimeOut = Join-Path $outDir "$safe.runtime.json"
  $listFile = Join-Path $outDir "$safe.list.txt"
  $staticExit = 99
  $utf8Exit = 99
  $runtimeExit = 99
  if (Test-Path -LiteralPath $gameRoot -PathType Container) {
    try { & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Checker -GameRoot $gameRoot -OutputFile $staticOut *> (Join-Path $outDir "$safe.static.log"); $staticExit = $LASTEXITCODE } catch { $staticExit = 99 }
    try { & $node $Utf8Script $gameRoot $utf8Out *> (Join-Path $outDir "$safe.utf8.log"); $utf8Exit = $LASTEXITCODE } catch { $utf8Exit = 99 }
    [IO.File]::WriteAllText($listFile, $game, (New-Object Text.UTF8Encoding($false)))
    try { & $node $RuntimeScript $Root $runtimeOut 0 1 $listFile *> (Join-Path $outDir "$safe.runtime.log"); $runtimeExit = $LASTEXITCODE } catch { $runtimeExit = 99 }
  }
  $static = if (Test-Path -LiteralPath $staticOut) { Get-Content -LiteralPath $staticOut -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null }
  $utf8 = if (Test-Path -LiteralPath $utf8Out) { Get-Content -LiteralPath $utf8Out -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null }
  $runtime = if (Test-Path -LiteralPath $runtimeOut) { Get-Content -LiteralPath $runtimeOut -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null }
  $staticPass = $null -ne $static -and $static.status -eq 'PASS' -and $staticExit -eq 0
  $utf8Pass = $null -ne $utf8 -and @($utf8 | Where-Object { -not $_.pass }).Count -eq 0 -and $utf8Exit -eq 0
  $runtimePass = $null -ne $runtime -and @($runtime | Where-Object { -not $_.pass }).Count -eq 0 -and $runtimeExit -eq 0
  $results.Add([pscustomobject]@{ game = $game; status = if ($staticPass -and $utf8Pass -and $runtimePass) { 'PASS' } else { 'REJECTED' }; static = $staticPass; utf8 = $utf8Pass; fileRuntime = $runtimePass; exits = [pscustomobject]@{ static = $staticExit; utf8 = $utf8Exit; fileRuntime = $runtimeExit } })
  $results | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $Report -Encoding UTF8
}
$results | ConvertTo-Json -Depth 8
if (@($results | Where-Object { $_.status -ne 'PASS' }).Count -gt 0) { exit 2 }
exit 0
