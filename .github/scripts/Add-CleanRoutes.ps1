param(
    [Parameter(Mandatory)]
    [string]$SiteDirectory
)

$ErrorActionPreference = 'Stop'
$site = (Resolve-Path -LiteralPath $SiteDirectory).Path
$pages = [ordered]@{
    'index.html' = './'
    'convert.html' = 'convert/'
    'island.html' = 'island/'
    'boost.html' = 'boost/'
    'ad-blocker.html' = 'ad-blocker/'
    'attendance.html' = 'attendance/'
    'account-settings.html' = 'account-settings/'
    'analytics.html' = 'analytics/'
    'admin.html' = 'admin/'
}

function Update-NavigationLinks([string]$Html, [string]$LocalRoute) {
    return [regex]::Replace($Html, '(?i)(<a\b[^>]*?\shref=")([^"]*)(")', {
        param($match)
        $href = $match.Groups[2].Value
        if ($href.StartsWith('#') -and $LocalRoute) {
            $href = $LocalRoute + $href
        } elseif ($href -match '^([a-z-]+\.html)(.*)$' -and $pages.Contains($Matches[1])) {
            $href = $pages[$Matches[1]] + $Matches[2]
        }
        return $match.Groups[1].Value + $href + $match.Groups[3].Value
    })
}

foreach ($page in $pages.Keys) {
    $path = Join-Path $site $page
    $route = $pages[$page]
    $source = [IO.File]::ReadAllText($path)
    $redirect = '<script src="clean-route.js" data-clean-path="{0}"></script>'
    if ($route -ne './') {
        $alias = Update-NavigationLinks $source $route
        $alias = $alias.Replace('<head>', '<head>' + '<base href="../">' + ($redirect -f './'))
        $directory = Join-Path $site $route
        [IO.Directory]::CreateDirectory($directory) | Out-Null
        [IO.File]::WriteAllText((Join-Path $directory 'index.html'), $alias)
    }
    $original = Update-NavigationLinks $source ''
    $original = $original.Replace('<head>', '<head>' + ($redirect -f $route))
    [IO.File]::WriteAllText($path, $original)
}
