[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$TargetRoot,
    [Parameter(Mandatory = $true)]
    [string]$OutputRoot,
    [string]$OfficialDocsRoot,
    [Int64]$MainLimitBytes = 20971520,
    [switch]$CheckBatchBoundary
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$skillRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$staticChecker = Join-Path $skillRoot 'scripts\package\Test-GamePackage.ps1'
$batchChecker = Join-Path $skillRoot 'scripts\package\Test-BatchPackage.ps1'
$utf8Checker = Join-Path $skillRoot 'scripts\runtime\check-utf8-garbled.cjs'
$runtimeChecker = Join-Path $skillRoot 'scripts\runtime\run-file-runtime-audit.cjs'
$qaRuntimeLock = Join-Path $skillRoot 'scripts\qa\runtime-lock.json'

foreach ($requiredTool in @($staticChecker, $batchChecker, $utf8Checker, $runtimeChecker, $qaRuntimeLock)) {
    if (-not (Test-Path -LiteralPath $requiredTool -PathType Leaf)) { throw "Skill tool missing: $requiredTool" }
}

$target = [IO.Path]::GetFullPath($TargetRoot).TrimEnd('\', '/')
$output = [IO.Path]::GetFullPath($OutputRoot).TrimEnd('\', '/')
if (-not (Test-Path -LiteralPath $target -PathType Container)) { throw "Target root not found: $target" }
New-Item -ItemType Directory -Path $output -Force | Out-Null
$targetPrefix = $target + '\'
if ($output.Equals($target, [StringComparison]::OrdinalIgnoreCase) -or $output.StartsWith($targetPrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'OutputRoot must be outside TargetRoot so evidence cannot enter the delivered package.'
}
if ($MainLimitBytes -lt 1) { throw 'MainLimitBytes must be positive.' }

$knownNonGameDirs = @('node_modules', '.git', 'screenshots', 'screenshot', 'test', 'tests', 'qa', 'evidence', 'edge-profile', 'chrome-profile', 'browser-profile', 'imagegen-source', 'tmp', 'reports')
function Get-GameRoots {
    param([string]$Root)
    $directIndex = Join-Path $Root 'index.html'
    if (Test-Path -LiteralPath $directIndex -PathType Leaf) { return @($Root) }
    return @(Get-ChildItem -LiteralPath $Root -Directory -Force | Where-Object {
        $_.Name -notin $knownNonGameDirs -and -not $_.Name.StartsWith('.')
    } | ForEach-Object { $_.FullName } | Sort-Object)
}
function Read-JsonFile {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    try { return Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json } catch { return $null }
}
function Invoke-ProcessCapture {
    param([string]$FilePath, [string[]]$Arguments, [string]$LogPath)
    $parent = Split-Path -Parent $LogPath
    if ($parent) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    $exitCode = 99
    try {
        & $FilePath @Arguments *> $LogPath
        $exitCode = if ($null -eq $LASTEXITCODE) { 0 } else { [int]$LASTEXITCODE }
    } catch {
        $_ | Out-String | Set-Content -LiteralPath $LogPath -Encoding UTF8
        $exitCode = 99
    }
    return $exitCode
}
function Get-GameLabel {
    param([string]$GameRoot)
    return (Split-Path -Leaf $GameRoot)
}

$officialRoot = $OfficialDocsRoot
if ([string]::IsNullOrWhiteSpace($officialRoot)) { $officialRoot = Join-Path (Split-Path -Parent $target) '必读文档' }
$officialRoot = [IO.Path]::GetFullPath($officialRoot)
$officialCandidates = @(
    (Join-Path $officialRoot '开发者必读.md'),
    (Join-Path $officialRoot '打包审核.md'),
    (Join-Path $officialRoot 'creator-packaging-report.docx'),
    (Join-Path $officialRoot '打包及命名规范v1.0(2).pdf')
)
$officialFound = @($officialCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
$officialEvidence = [pscustomobject]@{
    root = $officialRoot
    requiredFiles = $officialCandidates
    foundFiles = $officialFound
    complete = ($officialFound.Count -ge 3 -and ($officialFound | Where-Object { $_ -like '*creator-packaging-report*' }).Count -gt 0)
}

$gameRoots = @(Get-GameRoots -Root $target)
$detailRoot = Join-Path $output 'details'
New-Item -ItemType Directory -Path $detailRoot -Force | Out-Null
$nodeCommand = (Get-Command node.exe -ErrorAction SilentlyContinue)
$results = New-Object Collections.Generic.List[object]

foreach ($gameRoot in $gameRoots) {
    $game = Get-GameLabel $gameRoot
    $safe = $game -replace '[^A-Za-z0-9-]', '_'
    $gameOut = Join-Path $detailRoot $safe
    New-Item -ItemType Directory -Path $gameOut -Force | Out-Null
    $staticPath = Join-Path $gameOut 'static.json'
    $utf8Path = Join-Path $gameOut 'utf8.json'
    $runtimePath = Join-Path $gameOut 'file-runtime.json'
    $staticLog = Join-Path $gameOut 'static.log'
    $utf8Log = Join-Path $gameOut 'utf8.log'
    $runtimeLog = Join-Path $gameOut 'file-runtime.log'
    $staticExit = Invoke-ProcessCapture -FilePath 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $staticChecker, '-GameRoot', $gameRoot, '-OutputFile', $staticPath, '-MainLimitBytes', [string]$MainLimitBytes) -LogPath $staticLog
    $static = Read-JsonFile $staticPath
    $staticPass = $null -ne $static -and $static.status -eq 'PASS' -and $staticExit -eq 0

    $utf8Exit = 99
    $utf8 = $null
    if ($null -ne $nodeCommand) {
        $utf8Exit = Invoke-ProcessCapture -FilePath $nodeCommand.Source -Arguments @($utf8Checker, $gameRoot, $utf8Path) -LogPath $utf8Log
        $utf8 = Read-JsonFile $utf8Path
    }
    $utf8Pass = $null -ne $utf8 -and @($utf8 | Where-Object { -not $_.pass }).Count -eq 0 -and $utf8Exit -eq 0

    $runtimeExit = 99
    $runtime = $null
    $runtimeEvidence = 'unavailable'
    if ($null -ne $nodeCommand -and (Test-Path -LiteralPath (Join-Path $gameRoot 'index.html') -PathType Leaf)) {
        $listPath = Join-Path $gameOut 'game-list.txt'
        [IO.File]::WriteAllText($listPath, $game, [Text.UTF8Encoding]::new($false))
        $runtimeExit = Invoke-ProcessCapture -FilePath $nodeCommand.Source -Arguments @($runtimeChecker, (Split-Path -Parent $gameRoot), $runtimePath, '0', '1', $listPath) -LogPath $runtimeLog
        $runtime = Read-JsonFile $runtimePath
        $runtimeEvidence = 'executed'
    }
    $runtimePass = $null -ne $runtime -and @($runtime | Where-Object { -not $_.pass }).Count -eq 0 -and $runtimeExit -eq 0

    $status = if (-not $staticPass -or ($null -ne $nodeCommand -and -not $utf8Pass) -or ($null -ne $nodeCommand -and (Test-Path -LiteralPath (Join-Path $gameRoot 'index.html') -PathType Leaf) -and -not $runtimePass)) { 'FAIL' } elseif ($null -eq $nodeCommand) { '证据不足' } else { 'PASS' }
    $results.Add([pscustomobject]@{
        game = $game
        root = $gameRoot
        status = $status
        static = [pscustomobject]@{ status = if ($staticPass) { 'PASS' } else { 'FAIL' }; exitCode = $staticExit; report = $staticPath; log = $staticLog }
        utf8 = [pscustomobject]@{ status = if ($null -eq $nodeCommand) { '证据不足' } elseif ($utf8Pass) { 'PASS' } else { 'FAIL' }; exitCode = $utf8Exit; report = $utf8Path; log = $utf8Log }
        fileRuntime = [pscustomobject]@{ status = if ($null -eq $nodeCommand -or $runtimeEvidence -eq 'unavailable') { '证据不足' } elseif ($runtimePass) { 'PASS' } else { 'FAIL' }; exitCode = $runtimeExit; report = $runtimePath; log = $runtimeLog }
    })
}

$batchResult = $null
$batchExit = $null
if ($CheckBatchBoundary -and -not (Test-Path -LiteralPath (Join-Path $target 'index.html') -PathType Leaf)) {
    $batchPath = Join-Path $output 'batch.json'
    $batchLog = Join-Path $output 'batch.log'
    $batchExit = Invoke-ProcessCapture -FilePath 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $batchChecker, '-BatchRoot', $target, '-OutputFile', $batchPath) -LogPath $batchLog
    $batchResult = [pscustomobject]@{ status = if ($batchExit -eq 0) { 'PASS' } else { 'FAIL' }; exitCode = $batchExit; report = $batchPath; log = $batchLog }
}

$knownFailures = @($results | Where-Object { $_.status -eq 'FAIL' })
$insufficient = ($null -eq $nodeCommand -or -not $officialEvidence.complete)
$overall = if ($knownFailures.Count -gt 0 -or ($null -ne $batchResult -and $batchResult.status -eq 'FAIL')) { 'FAIL' } elseif ($insufficient) { '证据不足' } else { 'PASS' }
$summary = [ordered]@{
    schemaVersion = 1
    scannerVersion = '1.0.0'
    checkedAt = (Get-Date).ToString('o')
    targetRoot = $target
    outputRoot = $output
    mainLimitBytes = $MainLimitBytes
    officialEvidence = $officialEvidence
    mode = if ($gameRoots.Count -eq 1 -and $gameRoots[0] -eq $target) { 'single-game' } else { 'batch-or-staging' }
    gameCount = $gameRoots.Count
    status = $overall
    games = $results.ToArray()
    batch = $batchResult
    notes = @(
        'PASS requires official source evidence plus static, UTF-8/mojibake and file:// evidence.',
        'Warnings about preferred implementation details do not fail a package unless an authoritative rule requires them.',
        'All evidence is written outside the target root.'
    )
}
$summaryPath = Join-Path $output 'summary.json'
[IO.File]::WriteAllText($summaryPath, ($summary | ConvertTo-Json -Depth 30), [Text.UTF8Encoding]::new($false))
$summary | ConvertTo-Json -Depth 30
if ($overall -eq 'FAIL') { exit 2 }
if ($overall -eq '证据不足') { exit 3 }
exit 0