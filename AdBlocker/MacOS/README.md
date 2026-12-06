# Donut AdBlocker for macOS

The universal package supports Intel and Apple silicon Macs running macOS 13 or later. Open Donut AdBlocker from Applications and turn protection on to block known ad and tracker domains through the system hosts file. Changing protection prompts for administrator authorization. The app only changes its own marked section and leaves unrelated hosts entries in place.

Use **Check for updates** to discover a newer version. The app verifies the package against the checksum in the official update feed and opens it in macOS Installer. Open the app again after installation. Packages currently use an ad-hoc app signature and are distributed as a preview.

Use **Uninstall Donut AdBlocker** in the app before deleting it. This removes its hosts entries, the installed app, its package receipt, and the current user’s downloaded update cache.

Build on a Mac with Command Line Tools using `bash build.sh /absolute/path/to/output`. The build creates the universal PKG and a version file for the website publisher.
