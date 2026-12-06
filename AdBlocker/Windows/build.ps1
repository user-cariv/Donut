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

    $iscc = @(
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1

    if ($iscc) {
        Write-Host "Building installer..." -ForegroundColor Yellow
        [xml]$project = Get-Content -LiteralPath .\DonutBlocker\DonutBlocker.csproj -Raw
        $version = [string]$project.Project.PropertyGroup.Version
        & $iscc "/DAppVersion=$version" .\installer.iss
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
