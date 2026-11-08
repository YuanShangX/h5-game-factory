[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$BatchRoot,
    [string]$OutputFile
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($BatchRoot).TrimEnd('\', '/')
if (-not (Test-Path -LiteralPath $root -PathType Container)) { throw "Batch root not found: $root" }

$checks = New-Object Collections.Generic.List[object]
$failures = New-Object Collections.Generic.List[object]

function Add-Check {
    param([string]$Id, [bool]$Passed, [string]$Message, $Details = $null)
    $item = [pscustomobject]@{ id = $Id; passed = $Passed; severity = 'P0'; message = $Message; details = $Details }
    $checks.Add($item)
    if (-not $Passed) { $failures.Add($item) }
}

function Get-RelativePath {
    param([string]$Path)
    $full = [IO.Path]::GetFullPath($Path)
    if ($full.Length -le $root.Length) { return '.' }
    return $full.Substring($root.Length).TrimStart('\', '/').Replace('\', '/')
}

$directDirs = @(Get-ChildItem -LiteralPath $root -Directory -Force)
$gameDirs = @($directDirs | Where-Object {
    (Test-Path -LiteralPath (Join-Path $_.FullName 'index.html') -PathType Leaf) -and
    (Test-Path -LiteralPath (Join-Path $_.FullName 'manifest.json') -PathType Leaf)
})
$nonGameDirs = @($directDirs | Where-Object { $_.FullName -notin $gameDirs.FullName } | ForEach-Object { Get-RelativePath $_.FullName })

$batchName = Split-Path -Leaf $root
$suffixMatch = [regex]::Match($batchName, '-(?<count>\d+)$')
$declaredCount = if ($suffixMatch.Success) { [int]$suffixMatch.Groups['count'].Value } else { -1 }
Add-Check -Id 'batch-count-suffix' -Passed ($suffixMatch.Success -and $declaredCount -eq $gameDirs.Count) -Message 'Batch suffix count matches the actual number of game roots.' -Details ([pscustomobject]@{ batch = $batchName; declared = $declaredCount; actual = $gameDirs.Count })

$allFiles = @(Get-ChildItem -LiteralPath $root -Recurse -Force -File)
$allDirs = @(Get-ChildItem -LiteralPath $root -Recurse -Force -Directory)
$nestedZips = @($allFiles | Where-Object { $_.Extension -ieq '.zip' } | ForEach-Object { Get-RelativePath $_.FullName })
$artifactNames = @('node_modules', '.git', 'screenshots', 'screenshot', 'test', 'tests', 'qa', 'evidence', 'edge-profile', 'chrome-profile', 'browser-profile', 'imagegen-source')
$artifacts = @($allDirs | Where-Object { $_.Name -in $artifactNames } | ForEach-Object { Get-RelativePath $_.FullName })
Add-Check -Id 'batch-boundary' -Passed ($nestedZips.Count -eq 0 -and $artifacts.Count -eq 0) -Message 'Batch contains no nested ZIP or development/QA artifact directories.' -Details @($nestedZips + $artifacts)

$result = [ordered]@{
    schemaVersion = 1
    scannerVersion = '1.0.0'
    status = if ($failures.Count -eq 0) { 'PASS' } else { 'FAIL' }
    batchRoot = $root
    checkedAt = (Get-Date).ToString('o')
    metrics = [ordered]@{ directDirectoryCount = $directDirs.Count; gameRootCount = $gameDirs.Count; nonGameDirectoryCount = $nonGameDirs.Count }
    checks = $checks.ToArray()
    failures = $failures.ToArray()
    nonGameDirectories = $nonGameDirs
}

$json = $result | ConvertTo-Json -Depth 20
if (-not [string]::IsNullOrWhiteSpace($OutputFile)) {
    $outputPath = [IO.Path]::GetFullPath($OutputFile)
    $parent = Split-Path -Parent $outputPath
    if ($parent) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    [IO.File]::WriteAllText($outputPath, $json, (New-Object Text.UTF8Encoding($false)))
}
$json
if ($failures.Count -gt 0) { exit 2 }
exit 0
