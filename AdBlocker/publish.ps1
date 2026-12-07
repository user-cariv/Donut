param(
    [Parameter(Mandatory)][string]$SiteDirectory,
    [Parameter(Mandatory)][string]$MacPackageDirectory
)

$ErrorActionPreference = 'Stop'
$site = (Resolve-Path -LiteralPath $SiteDirectory).Path
$appRoot = Join-Path $site 'ad-blocker'
$releaseBase = 'https://user-cariv.github.io/Donut-Studio/ad-blocker'

function Publish-Package([string]$Platform, [string]$Version, [string]$Source, [string]$Extension) {
    if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Invalid $Platform release version: $Version" }
    if (!(Test-Path -LiteralPath $Source -PathType Leaf)) { throw "Missing $Platform package: $Source" }
    $directory = Join-Path $appRoot $Platform
    $relativePath = if ($Platform -eq 'windows') {
        "$Version/$(Split-Path -Path $Source -Leaf)"
    } else {
        "donut-adblocker-$Version.$Extension"
    }
    $destination = Join-Path $directory $relativePath
    New-Item -ItemType Directory -Path (Split-Path -Path $destination -Parent) -Force | Out-Null
    Copy-Item -LiteralPath $Source -Destination $destination -Force
    $hash = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()
    $urlPath = ($relativePath.Split('/') | ForEach-Object { [uri]::EscapeDataString($_) }) -join '/'
    @{
        version = $Version
        download = "$releaseBase/$Platform/$urlPath"
        sha256 = $hash
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $directory 'update.json') -Encoding utf8
    return "ad-blocker/$Platform/$urlPath"
}

[xml]$windowsProject = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'Windows/DonutBlocker/DonutBlocker.csproj') -Raw
$windowsVersion = [string]$windowsProject.Project.PropertyGroup.Version
$windowsInstaller = Join-Path $PSScriptRoot 'Windows/installer-output/Install Donut Blocker.exe'
$windowsLink = Publish-Package 'windows' $windowsVersion $windowsInstaller 'exe'

$macVersion = (Get-Content -LiteralPath (Join-Path $MacPackageDirectory 'version.txt') -Raw).Trim()
$macInstaller = Join-Path $MacPackageDirectory "donut-adblocker-$macVersion.pkg"
$macLink = Publish-Package 'macos' $macVersion $macInstaller 'pkg'

$extensionDirectory = Join-Path $PSScriptRoot 'Extension'
$manifest = Get-Content -LiteralPath (Join-Path $extensionDirectory 'manifest.json') -Raw | ConvertFrom-Json
$bundleVersion = (Get-Content -LiteralPath (Join-Path $extensionDirectory 'bundle-version.txt') -Raw).Trim()
if ($bundleVersion -ne $manifest.version) { throw 'The browser extension bundle marker does not match the manifest version' }
$zip = Join-Path $env:RUNNER_TEMP "donut-adblocker-extension-$($manifest.version).zip"
$files = @(Get-ChildItem -LiteralPath $extensionDirectory -Name | Where-Object { $_ -notin @('README.md', 'update.json') })
& tar.exe -cf $zip --format zip -C $extensionDirectory -- @files
if ($LASTEXITCODE -ne 0) { throw 'Could not package the browser extension' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($zip)
try {
    foreach ($entry in @('manifest.json', 'bundle-version.txt', 'updater.js', 'background.js', 'popup.html', 'popup.js', 'popup.css', 'popup-guard.js', 'popup-settings.js', 'usage-analytics.js', 'rules/ads.json')) {
        if (!$archive.GetEntry($entry)) { throw "The extension archive is missing $entry" }
    }
} finally { $archive.Dispose() }
$extensionLink = Publish-Package 'extension' $manifest.version $zip 'zip'

$page = Join-Path $site 'ad-blocker.html'
$html = Get-Content -LiteralPath $page -Raw
foreach ($pair in @{
    'ad-blocker/windows/latest.exe' = $windowsLink
    'ad-blocker/macos/latest.pkg' = $macLink
    'ad-blocker/extension/latest.zip' = $extensionLink
}.GetEnumerator()) {
    if (!$html.Contains($pair.Key)) { throw "Missing download link in the AdBlocker page: $($pair.Key)" }
    $html = $html.Replace($pair.Key, $pair.Value)
}
Set-Content -LiteralPath $page -Value $html -Encoding utf8
