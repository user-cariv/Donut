# Builds Donut Blocker and, if Inno Setup is installed, the installer.
# Requirements: .NET 8 SDK (https://dotnet.microsoft.com/download), optional Inno Setup 6 (https://jrsoftware.org/isinfo.php)
#
#   powershell -ExecutionPolicy Bypass -File .\build.ps1
#
$ErrorActionPreference = "Stop"
Push-Location $PSScriptRoot
try {
    Write-Host "Publishing..." -ForegroundColor Yellow
    dotnet publish .\DonutBlocker\DonutBlocker.csproj -c Release -r win-x64 --self-contained true `
        -p:DebugType=None -o .\publish
    if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed" }

    $extensionSource = Join-Path $PSScriptRoot '..\Extension'
    $extensionManifestPath = Join-Path $extensionSource 'manifest.json'
    if (!(Test-Path -LiteralPath $extensionManifestPath -PathType Leaf)) {
        throw "Browser extension manifest not found: $extensionManifestPath"
    }

    $extensionManifest = Get-Content -LiteralPath $extensionManifestPath -Raw | ConvertFrom-Json
    if ($extensionManifest.manifest_version -ne 3 -or $extensionManifest.version -notmatch '^\d+\.\d+\.\d+$') {
        throw 'Invalid browser extension manifest'
    }

    foreach ($requiredFile in @('background.js', 'popup.html', 'rules\ads.json')) {
        if (!(Test-Path -LiteralPath (Join-Path $extensionSource $requiredFile) -PathType Leaf)) {
            throw "Required browser extension file not found: $requiredFile"
        }
    }

    $extensionOutput = Join-Path $PSScriptRoot 'publish\browser-extension'
    if (Test-Path -LiteralPath $extensionOutput) {
        Remove-Item -LiteralPath $extensionOutput -Recurse -Force
    }
    New-Item -ItemType Directory -Path $extensionOutput -Force | Out-Null
    Get-ChildItem -LiteralPath $extensionSource -Force |
        Where-Object { $_.Name -notin @('README.md', 'update.json') } |
        ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $extensionOutput -Recurse -Force }
    Set-Content -LiteralPath (Join-Path $extensionOutput 'bundle-version.txt') -Value $extensionManifest.version -Encoding ascii
    Write-Host "Bundled browser extension v$($extensionManifest.version) in .\publish\Extension\browser-extension" -ForegroundColor Green

    $obsoleteLinksOutput = Join-Path $PSScriptRoot 'publish\browser-extension-links'
    if (Test-Path -LiteralPath $obsoleteLinksOutput) {
        Remove-Item -LiteralPath $obsoleteLinksOutput -Recurse -Force
    }

    $extensionContainer = Join-Path $PSScriptRoot 'publish\Extension'
    if (Test-Path -LiteralPath $extensionContainer) {
        Remove-Item -LiteralPath $extensionContainer -Recurse -Force
    }
    New-Item -ItemType Directory -Path $extensionContainer -Force | Out-Null
    $nestedExtensionOutput = Join-Path $extensionContainer 'browser-extension'
    Copy-Item -LiteralPath $extensionOutput -Destination $nestedExtensionOutput -Recurse -Force

    $chromeLink = Join-Path $PSScriptRoot 'Extension\Open Chrome Extensions.lnk'
    if (!(Test-Path -LiteralPath $chromeLink -PathType Leaf)) {
        throw "Chrome extension shortcut not found: $chromeLink"
    }
    $shortcutShell = New-Object -ComObject WScript.Shell
    $chromeShortcut = $shortcutShell.CreateShortcut($chromeLink)
    if ([IO.Path]::GetFileName($chromeShortcut.TargetPath) -ine 'chrome.exe' -or
        $chromeShortcut.Arguments -notmatch 'chrome://extensions/') {
        throw 'Chrome extension shortcut does not target chrome://extensions/.'
    }
    Copy-Item -LiteralPath $chromeLink -Destination $extensionContainer -Force

    $iscc = @(
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1

    if ($iscc) {
        Write-Host "Building installer..." -ForegroundColor Yellow
        [xml]$project = Get-Content -LiteralPath .\DonutBlocker\DonutBlocker.csproj -Raw
        $version = [string]$project.Project.PropertyGroup.Version
        & $iscc "/DAppVersion=$version" "/DExtensionVersion=$($extensionManifest.version)" .\installer.iss
        if ($LASTEXITCODE -ne 0) { throw "Inno Setup build failed" }
        $installer = ".\installer-output\Install Donut Blocker.exe"
        Write-Host "Done: $installer" -ForegroundColor Green

        # The app only installs an update whose SHA-256 matches the one in windows-update.json.
        $hash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
        Write-Host "SHA-256 for windows-update.json: $hash" -ForegroundColor Cyan
    } else {
        Write-Host "Inno Setup not found. The app itself is in .\publish\DonutBlocker.exe" -ForegroundColor Yellow
    }
} finally {
    Pop-Location
}
