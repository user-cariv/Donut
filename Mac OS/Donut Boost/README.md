# Donut Boost for macOS

Donut Boost is a SwiftUI downloader with a live network gauge, connection cards,
and download history. It requires an Apple silicon Mac running macOS 26 or
later and uses native Liquid Glass. Gauge and navigation animations respect Reduce Motion.

## Build on a Mac

Use an Xcode installation with the macOS 26 SDK or later. Run
`bash package-macos.sh` from this directory to create the Apple silicon
`build/Donut Boost.app` and `build/Donut-Boost-macOS.dmg`. The script uses the
same Donut Boost artwork as the Windows app for the app icon and header. Set `APPLE_SIGNING_IDENTITY`
to use a Developer ID certificate. Notarize the artifact before distributing it.

Direct HTTP and HTTPS downloads use URLSession and support pause, resume, and
cancel. YouTube downloads require `brew install yt-dlp ffmpeg deno`. They select
the highest available resolution up to 4K and merge the audio before completion.
The app uses macOS network routing and displays detected interfaces. Connection
bonding, per-interface speed limits, torrents, NZB, and YouTube pause are outside
this build.

## Chrome extension

Move the app to Applications and open it once. The existing Send to Donut Boost
extension can then open HTTP and HTTPS links for review using its popup or
context menu. To use the signed-in download button, open **Chrome extension**
in Donut Boost, enter the extension ID from `chrome://extensions`, and click
**Register**. Register again if the app moves or the extension ID changes.
Signed-in downloads accept direct HTTPS file links. Cookies are scoped to the
original HTTPS host, port, and path, and the download uses an ephemeral session.
