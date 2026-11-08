[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$GameRoot,
    [string]$OutputFile,
    [Int64]$MainLimitBytes = 20971520
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$mainLimitLabel = ('{0:N0} MB' -f ($MainLimitBytes / 1MB))
if ($MainLimitBytes -lt 1) { throw 'MainLimitBytes must be positive.' }
$root = [IO.Path]::GetFullPath($GameRoot).TrimEnd('\', '/')
if (-not (Test-Path -LiteralPath $root -PathType Container)) { throw "Game root not found: $root" }

$checks = New-Object Collections.Generic.List[object]
$failures = New-Object Collections.Generic.List[object]
$warnings = New-Object Collections.Generic.List[object]

function Add-Check {
    param([string]$Id, [bool]$Passed, [string]$Message, [string]$Severity = 'P1', $Details = $null)
    $item = [pscustomobject]@{ id = $Id; passed = $Passed; severity = $Severity; message = $Message; details = $Details }
    $checks.Add($item)
    if (-not $Passed) {
        if ($Severity -in @('P0', 'P1')) { $failures.Add($item) } else { $warnings.Add($item) }
    }
}

function Get-RelativePathSafe {
    param([string]$Path)
    $full = [IO.Path]::GetFullPath($Path)
    if ($full.Length -le $root.Length) { return '.' }
    return $full.Substring($root.Length).TrimStart('\', '/').Replace('\', '/')
}

function Read-JsonChecked {
    param([string]$Path, [string]$CheckId)
    try {
        $value = Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
        Add-Check -Id $CheckId -Passed $true -Message "Valid JSON: $(Get-RelativePathSafe $Path)"
        return $value
    } catch {
        Add-Check -Id $CheckId -Passed $false -Severity 'P0' -Message "Invalid JSON: $(Get-RelativePathSafe $Path)" -Details $_.Exception.Message
        return $null
    }
}

function Get-PngDimensions {
    param([string]$Path)
    [byte[]]$bytes = [IO.File]::ReadAllBytes($Path)
    if ($bytes.Length -lt 24 -or $bytes[0] -ne 137 -or $bytes[1] -ne 80 -or $bytes[2] -ne 78 -or $bytes[3] -ne 71) { return $null }
    $width = [int]((([int]$bytes[16]) -shl 24) -bor (([int]$bytes[17]) -shl 16) -bor (([int]$bytes[18]) -shl 8) -bor ([int]$bytes[19]))
    $height = [int]((([int]$bytes[20]) -shl 24) -bor (([int]$bytes[21]) -shl 16) -bor (([int]$bytes[22]) -shl 8) -bor ([int]$bytes[23]))
    return [pscustomobject]@{ width = $width; height = $height }
}

function Remove-JsNonCode {
    param([string]$Text)
    $value = [regex]::Replace($Text, '(?s)"(?:\\.|[^"\\])*"', '""')
    $value = [regex]::Replace($value, "(?s)'(?:\\.|[^'\\])*'", "''")
    $value = [regex]::Replace($value, '(?s)`(?:\\.|[^`\\])*`', '``')
    $value = [regex]::Replace($value, '(?s)/\*.*?\*/', ' ')
    $value = [regex]::Replace($value, '(?m)//[^\r\n]*$', ' ')
    return $value
}

$required = @(
    'index.html',
    'manifest.json',
    'icon.png',
    'asset_map.json',
    'game_config.json',
    'cover/poster.jpg'
)
foreach ($relative in $required) {
    $path = Join-Path $root ($relative.Replace('/', '\'))
    Add-Check -Id "required:$relative" -Passed (Test-Path -LiteralPath $path -PathType Leaf) -Severity 'P0' -Message "Required file: $relative"
}

$leafName = Split-Path -Leaf $root
Add-Check -Id 'folder-name' -Passed ($leafName -match '^[A-Za-z0-9-]+$') -Severity 'P0' -Message 'Game folder name uses only ASCII letters, digits and hyphens.' -Details $leafName

$allFiles = @(Get-ChildItem -LiteralPath $root -Recurse -Force -File)
$allDirs = @(Get-ChildItem -LiteralPath $root -Recurse -Force -Directory)
$htmlFiles = @($allFiles | Where-Object { $_.Extension -ieq '.html' })
Add-Check -Id 'single-index-html' -Passed ($htmlFiles.Count -eq 1 -and (Get-RelativePathSafe $htmlFiles[0].FullName) -ceq 'index.html') -Severity 'P0' -Message 'Package contains exactly one HTML file and it is root index.html.' -Details @($htmlFiles | ForEach-Object { Get-RelativePathSafe $_.FullName })
$indexTitle = ''
$indexPath = Join-Path $root 'index.html'
if (Test-Path -LiteralPath $indexPath -PathType Leaf) {
    $indexHtml = Get-Content -LiteralPath $indexPath -Raw -Encoding UTF8
    $titleMatch = [regex]::Match($indexHtml, '(?is)<title\b[^>]*>(.*?)</title>')
    if ($titleMatch.Success) { $indexTitle = ($titleMatch.Groups[1].Value -replace '\s+', ' ').Trim() }
}
Add-Check -Id 'html-title-name-sync' -Passed (-not [string]::IsNullOrWhiteSpace($indexTitle) -and $indexTitle -match '^[A-Za-z0-9-]+$' -and $indexTitle -ceq $leafName) -Severity 'P0' -Message 'Root HTML title matches the normalized game folder name.' -Details $indexTitle

$forbiddenExtensions = @('.exe', '.dll', '.so', '.dylib', '.swf', '.bat', '.sh', '.map')
$forbiddenNames = @('.DS_Store', 'Thumbs.db')
$badFiles = @($allFiles | Where-Object { $_.Extension.ToLowerInvariant() -in $forbiddenExtensions -or $_.Name -in $forbiddenNames } | ForEach-Object { Get-RelativePathSafe $_.FullName })
$artifactDirNames = @('node_modules', '.git', 'screenshots', 'screenshot', 'test', 'tests', 'qa', 'evidence', 'edge-profile', 'chrome-profile', 'browser-profile', 'imagegen-source')
$badDirs = @($allDirs | Where-Object { $_.Name -in $artifactDirNames } | ForEach-Object { Get-RelativePathSafe $_.FullName })
$nestedZipFiles = @($allFiles | Where-Object { $_.Extension -ieq '.zip' } | ForEach-Object { Get-RelativePathSafe $_.FullName })
Add-Check -Id 'forbidden-files' -Passed (($badFiles.Count + $badDirs.Count + $nestedZipFiles.Count) -eq 0) -Severity 'P0' -Message 'No forbidden executable, source-map, cache, test, QA, evidence or nested ZIP artifacts.' -Details @($badFiles + $badDirs + $nestedZipFiles)

$coverRoot = Join-Path $root 'cover'
$mainBytes = [int64]0
foreach ($file in $allFiles) {
    if (-not $file.FullName.StartsWith(($coverRoot.TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase)) { $mainBytes += $file.Length }
}
Add-Check -Id 'main-size' -Passed ($mainBytes -le $MainLimitBytes) -Severity 'P0' -Message "Main package excluding cover is at most $mainLimitLabel." -Details ([pscustomobject]@{ bytes = $mainBytes; limit = $MainLimitBytes })

$posterPath = Join-Path $root 'cover\poster.jpg'
if (Test-Path -LiteralPath $posterPath) {
    $posterBytes = (Get-Item -LiteralPath $posterPath).Length
    Add-Check -Id 'poster-size' -Passed ($posterBytes -lt 500KB) -Severity 'P0' -Message 'cover/poster.jpg is smaller than 500KB.' -Details $posterBytes
}
$previewPath = Join-Path $root 'cover\preview.mp4'
if (Test-Path -LiteralPath $previewPath) {
    $previewBytes = (Get-Item -LiteralPath $previewPath).Length
    Add-Check -Id 'preview-size' -Passed ($previewBytes -le 2MB) -Severity 'P0' -Message 'Optional preview.mp4 is at most 2MB.' -Details $previewBytes
    Add-Check -Id 'preview-metadata' -Passed $false -Severity 'P2' -Message 'Preview duration, codec and 9:16 ratio require media metadata verification.'
}

$iconPath = Join-Path $root 'icon.png'
if (Test-Path -LiteralPath $iconPath) {
    $iconSize = Get-PngDimensions -Path $iconPath
    Add-Check -Id 'icon-dimensions' -Passed ($null -ne $iconSize -and $iconSize.width -eq 512 -and $iconSize.height -eq 512) -Severity 'P0' -Message 'icon.png is a 512x512 PNG.' -Details $iconSize
}

$manifest = $null
$manifestPath = Join-Path $root 'manifest.json'
if (Test-Path -LiteralPath $manifestPath) { $manifest = Read-JsonChecked -Path $manifestPath -CheckId 'manifest-json' }
if ($null -ne $manifest) {
    $name = $manifest.PSObject.Properties['name']
    $desc = $manifest.PSObject.Properties['shortDescription']
    $version = $manifest.PSObject.Properties['version']
    $category = $manifest.PSObject.Properties['category']
    $languages = $manifest.PSObject.Properties['languages']
    $cover = $manifest.PSObject.Properties['cover']
    $manifestNameValue = if ($null -ne $name) { [string]$name.Value } else { '' }
    Add-Check -Id 'manifest-name' -Passed ($null -ne $name -and $name.Value -is [string] -and -not [string]::IsNullOrWhiteSpace($manifestNameValue)) -Message 'manifest.name is a non-empty string.'
    Add-Check -Id 'manifest-name-sync' -Passed ($manifestNameValue -match '^[A-Za-z0-9-]+$' -and $manifestNameValue -ceq $leafName) -Severity 'P0' -Message 'manifest.name matches the normalized game folder name.' -Details $manifestNameValue
    $shortName = $manifest.PSObject.Properties['short_name']
    if ($null -ne $shortName) {
        $shortNameValue = [string]$shortName.Value
        Add-Check -Id 'manifest-short-name-sync' -Passed ($shortNameValue -match '^[A-Za-z0-9-]+$' -and $shortNameValue -ceq $leafName) -Severity 'P0' -Message 'Existing manifest.short_name matches the normalized game folder name.' -Details $shortNameValue
    } else {
        Add-Check -Id 'manifest-short-name-sync' -Passed $true -Severity 'P2' -Message 'manifest.short_name is absent; no existing short_name value to validate.'
    }
    $descValue = if ($null -ne $desc) { [string]$desc.Value } else { '' }
    Add-Check -Id 'manifest-description' -Passed ($null -ne $desc -and $desc.Value -is [string] -and $descValue.Length -le 80 -and $descValue -notmatch '[\r\n<>]') -Message 'manifest.shortDescription is plain text of at most 80 characters.' -Details $descValue
    Add-Check -Id 'manifest-version' -Passed ($null -ne $version -and [string]$version.Value -match '^\d+\.\d+\.\d+$') -Message 'manifest.version is strict SemVer.' -Details $(if ($null -ne $version) { $version.Value } else { $null })
    $allowedCategories = @('casual', 'arcade', 'puzzle', 'action', 'rpg', 'sim', 'sports', 'other')
    Add-Check -Id 'manifest-category' -Passed ($null -ne $category -and [string]$category.Value -in $allowedCategories) -Message 'manifest.category uses the allowed enum.' -Details $(if ($null -ne $category) { $category.Value } else { $null })
    $languageValues = if ($null -ne $languages) { @($languages.Value) } else { @() }
    Add-Check -Id 'manifest-language' -Passed ($languageValues -contains 'en') -Message 'manifest.languages contains en.' -Details $languageValues
    $posterValue = if ($null -ne $cover -and $null -ne $cover.Value -and $null -ne $cover.Value.PSObject.Properties['poster']) { [string]$cover.Value.poster } else { '' }
    Add-Check -Id 'manifest-cover' -Passed ($posterValue -ceq 'cover/poster.jpg') -Message 'manifest.cover.poster is cover/poster.jpg.' -Details $posterValue
}

$assetMap = $null
$assetMapPath = Join-Path $root 'asset_map.json'
if (Test-Path -LiteralPath $assetMapPath) { $assetMap = Read-JsonChecked -Path $assetMapPath -CheckId 'asset-map-json' }
if ($null -ne $assetMap) {
    $assetsProperty = $assetMap.PSObject.Properties['assets']
    $assets = if ($null -ne $assetsProperty) { @($assetsProperty.Value) } else { @() }
    Add-Check -Id 'asset-map-array' -Passed ($null -ne $assetsProperty) -Message 'asset_map.json contains assets.'
    $ids = @{}
    $assetProblems = New-Object Collections.Generic.List[string]
    foreach ($asset in $assets) {
        $missing = @()
        foreach ($field in @('id', 'url', 'type', 'subtype', 'aspect_ratio', 'prompt')) {
            if ($null -eq $asset.PSObject.Properties[$field] -or [string]::IsNullOrWhiteSpace([string]$asset.$field)) { $missing += $field }
        }
        if ($missing.Count -gt 0) { $assetProblems.Add("asset missing fields: $($missing -join ', ')"); continue }
        $id = [string]$asset.id
        if ($ids.ContainsKey($id)) { $assetProblems.Add("duplicate asset id: $id") } else { $ids[$id] = $true }
        if ([string]$asset.type -notin @('image', 'audio', 'animation')) { $assetProblems.Add("invalid type for ${id}: $($asset.type)") }
        $url = ([string]$asset.url).Replace('/', '\')
        if ([IO.Path]::IsPathRooted($url) -or $url -match '^[a-zA-Z][a-zA-Z0-9+.-]*:' -or $url -match '^\\\\') {
            $assetProblems.Add("non-local asset url for ${id}: $($asset.url)")
        } else {
            $candidate = [IO.Path]::GetFullPath((Join-Path $root $url))
            if (-not $candidate.StartsWith(($root + '\'), [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $candidate -PathType Leaf)) {
                $assetProblems.Add("missing or escaping asset for ${id}: $($asset.url)")
            }
        }
    }
    Add-Check -Id 'asset-map-items' -Passed ($assetProblems.Count -eq 0) -Severity 'P0' -Message 'Every asset entry is complete, unique, local and points to a real file.' -Details @($assetProblems)
}

$config = $null
$configPath = Join-Path $root 'game_config.json'
if (Test-Path -LiteralPath $configPath) { $config = Read-JsonChecked -Path $configPath -CheckId 'game-config-json' }
if ($null -ne $config) {
    Add-Check -Id 'game-config-nonempty' -Passed (@($config.PSObject.Properties).Count -gt 0) -Severity 'P0' -Message 'game_config.json contains adjustable business configuration.'
}

$runtimeFiles = @($allFiles | Where-Object { $_.Extension.ToLowerInvariant() -in @('.html', '.js', '.css') })
$rawParts = New-Object Collections.Generic.List[string]
$codeParts = New-Object Collections.Generic.List[string]
$runtimeLock = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\qa\runtime-lock.json') -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($file in $runtimeFiles) {
    $relative = Get-RelativePathSafe $file.FullName
    $locked = @($runtimeLock.entries | Where-Object { $_.path -ceq $relative })
    if ($locked.Count -eq 1) {
        $hasher = [Security.Cryptography.SHA256]::Create()
        try { $actualHash = [BitConverter]::ToString($hasher.ComputeHash([IO.File]::ReadAllBytes($file.FullName))).Replace('-', '').ToLowerInvariant() } finally { $hasher.Dispose() }
        $matches = $actualHash -ceq $locked[0].sha256
        Add-Check -Id "runtime-integrity:$relative" -Passed $matches -Severity 'P0' -Message 'Vendored engine matches the independently pinned official runtime hash.'
        if ($matches) { continue }
    }
    $text = Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8
    $rawParts.Add("`n/* FILE: $(Get-RelativePathSafe $file.FullName) */`n$text")
    if ($file.Extension -ieq '.js' -or $file.Extension -ieq '.html') { $codeParts.Add((Remove-JsNonCode -Text $text)) }
}
$rawRuntime = $rawParts -join "`n"
$codeRuntime = $codeParts -join "`n"

$forbiddenPatterns = [ordered]@{
    'eval' = '\beval\s*\('
    'new-function' = '\bnew\s+Function\s*\('
    'get-user-media' = '\bgetUserMedia\b'
    'rtc' = '\bRTCPeerConnection\b'
    'cookie-write' = '\bdocument\s*\.\s*cookie\s*='
    'window-open' = '\bwindow\s*\.\s*open\s*\('
    'location-write' = '\b(?:window\s*\.\s*)?location\s*\.\s*href\s*='
}
$forbiddenHits = New-Object Collections.Generic.List[string]
foreach ($entry in $forbiddenPatterns.GetEnumerator()) {
    if ($codeRuntime -match $entry.Value) { $forbiddenHits.Add($entry.Key) }
}
if ($rawRuntime -match '(?i)<\s*(?:iframe|frame)\b') { $forbiddenHits.Add('frame-element') }
Add-Check -Id 'forbidden-runtime-api' -Passed ($forbiddenHits.Count -eq 0) -Severity 'P0' -Message 'No prohibited runtime API or module dependency.' -Details @($forbiddenHits | Select-Object -Unique)

$externalPatterns = @(
    '(?i)(?:src|href)\s*=\s*["'']\s*(?:https?:|wss?:|//)',
    '(?i)url\s*\(\s*["'']?\s*(?:https?:|//)',
    '(?i)\.src\s*=\s*["'']\s*(?:https?:|//)',
    '(?i)new\s+Audio\s*\(\s*["'']\s*(?:https?:|//)'
)
$externalHits = @($externalPatterns | Where-Object { $rawRuntime -match $_ })
Add-Check -Id 'offline-external-runtime' -Passed ($externalHits.Count -eq 0) -Severity 'P0' -Message 'Runtime source has no external script, image, font, audio or navigation dependency.' -Details $externalHits

$requiredCode = [ordered]@{
    'window-lib' = 'window\s*\.\s*lib\b'
    'window-lib-getAsset' = '(?:window\s*\.\s*lib\s*\.\s*getAsset\b|window\s*\.\s*lib\s*=\s*\{[\s\S]{0,5000}?\bgetAsset\s*(?::|\())'
    'window-gameConfig' = 'window\s*\.\s*gameConfig\b'
    'window-gameConfig-get' = '(?:window\s*\.\s*gameConfig\s*\.\s*get\s*\(|window\s*\.\s*gameConfig\s*=\s*\{[\s\S]{0,5000}?\bget\s*(?::|\(|(?=[,}])))'
    'window-gameConfig-set' = '(?:window\s*\.\s*gameConfig\s*\.\s*set\b|window\s*\.\s*gameConfig\s*=\s*\{[\s\S]{0,5000}?\bset\s*(?::|\(|(?=[,}]))|window\s*\.\s*gameConfig\s*=\s*[\s\S]{0,5000}?\breturn\s*\{[\s\S]{0,500}?\bset\b)' 
    'safe-area-bridge' = '(?:window\s*\.\s*)?bridge\s*\.\s*viewport\s*\.\s*getSafeArea\s*\('
}
foreach ($entry in $requiredCode.GetEnumerator()) {
    Add-Check -Id "api:$($entry.Key)" -Passed ($rawRuntime -match $entry.Value) -Severity 'P0' -Message "Required runtime API present: $($entry.Key)"
}
Add-Check -Id 'game-config-reference' -Passed ($rawRuntime -match '(?:game_config\.json|game_config\.js|config_source\.js|data-json-mirror)') -Severity 'P2' -Message 'Runtime source exposes a traceable game_config.json or local mirror contract.'
Add-Check -Id 'viewport-cover' -Passed ($rawRuntime -match '(?i)viewport-fit\s*=\s*cover') -Severity 'P2' -Message 'Viewport uses viewport-fit=cover.'
Add-Check -Id 'safe-area-css' -Passed ($rawRuntime -match 'safe-area-inset-') -Severity 'P2' -Message 'CSS handles safe-area-inset values.'
Add-Check -Id 'device-pixel-ratio' -Passed ($codeRuntime -match '\bdevicePixelRatio\b') -Severity 'P2' -Message 'Runtime handles devicePixelRatio.'
Add-Check -Id 'resize' -Passed ($rawRuntime -match '(?:addEventListener\s*\(\s*["'']resize["'']|\.onresize\s*=)') -Severity 'P2' -Message 'Runtime handles viewport resize.'
Add-Check -Id 'pointer-input' -Passed ($rawRuntime -match '(?i)(?:pointerdown|pointerup|pointermove|PointerEvent)') -Severity 'P2' -Message 'Runtime uses Pointer Events.'
Add-Check -Id 'touch-action' -Passed ($rawRuntime -match '(?i)touch-action\s*:') -Severity 'P2' -Message 'Gameplay touch-action is explicitly controlled.'

$usesFallbackStorage = $codeRuntime -match '\b(?:localStorage|indexedDB)\b'
$hasBridgeStorage = $rawRuntime -match '(?:(?:window\s*\.\s*)?bridge|getBridge\s*\(\s*\))\s*\.\s*storage\b'
Add-Check -Id 'storage-priority' -Passed ((-not $usesFallbackStorage) -or $hasBridgeStorage) -Severity 'P0' -Message 'Fallback web storage is not used without bridge.storage support.'

$result = [ordered]@{
    schemaVersion = 1
    scannerVersion = '1.2.0'
    status = if ($failures.Count -eq 0) { 'PASS' } else { 'FAIL' }
    gameRoot = $root
    checkedAt = (Get-Date).ToString('o')
    metrics = [ordered]@{
        fileCount = $allFiles.Count
        htmlCount = $htmlFiles.Count
        mainBytesExcludingCover = $mainBytes
        mainLimitBytes = $MainLimitBytes
    }
    checks = $checks.ToArray()
    failures = $failures.ToArray()
    warnings = $warnings.ToArray()
}

$json = $result | ConvertTo-Json -Depth 30
if (-not [string]::IsNullOrWhiteSpace($OutputFile)) {
    $outputPath = [IO.Path]::GetFullPath($OutputFile)
    $parent = Split-Path -Parent $outputPath
    if ($parent) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    [IO.File]::WriteAllText($outputPath, $json, (New-Object Text.UTF8Encoding($false)))
}
$json
if ($failures.Count -gt 0) { exit 2 }
exit 0
