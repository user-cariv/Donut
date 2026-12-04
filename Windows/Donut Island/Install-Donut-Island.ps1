$ErrorActionPreference = "Stop"

$appRoot = $PSScriptRoot
$manifest = Join-Path $appRoot "AppxManifest.xml"
$exe = Join-Path $appRoot "WinIsland.exe"
$assets = Join-Path $appRoot "Assets"

if (!(Test-Path -LiteralPath $manifest -PathType Leaf)) {
    throw "AppxManifest.xml is missing from the extracted Donut Island folder."
}
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) {
    throw "WinIsland.exe is missing from the extracted Donut Island folder."
}

Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Force $assets | Out-Null
function New-Logo($name, $size) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    try {
        $graphics = [System.Drawing.Graphics]::FromImage($bmp)
        try { $graphics.Clear([System.Drawing.Color]::Black) }
        finally { $graphics.Dispose() }
        $bmp.Save((Join-Path $assets $name), [System.Drawing.Imaging.ImageFormat]::Png)
    }
    finally { $bmp.Dispose() }
}

New-Logo "StoreLogo.png" 50
New-Logo "Square44.png" 44
New-Logo "Square150.png" 150

$installed = Get-AppxPackage -Name WinIsland
foreach ($package in $installed) {
    Remove-AppxPackage -Package $package.PackageFullName
}

try {
    $installed = Get-AppxPackage -Name WinIsland
    foreach ($package in $installed) {
        Remove-AppxPackage -Package $package.PackageFullName
    }

    Add-AppxPackage -Register $manifest -ExternalLocation $appRoot
    Write-Host "Donut Island is registered."
}
catch {
    Write-Error "Windows could not register Donut Island. Enable Developer Mode in Settings > System > For developers, then run this installer again. $($_.Exception.Message)"
    exit 1
}
