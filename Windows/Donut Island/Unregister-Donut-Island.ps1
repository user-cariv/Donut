$ErrorActionPreference = "Stop"

$installed = Get-AppxPackage -Name WinIsland
foreach ($package in $installed) {
    Remove-AppxPackage -Package $package.PackageFullName
}
