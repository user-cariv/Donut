#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

version=1.0.1
output="${1:?Specify an output directory}"
mkdir -p "$output"
output="$(cd "$output" && pwd)"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
app="$stage/Donut AdBlocker.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"

for arch in x86_64 arm64; do
  xcrun swiftc -swift-version 5 -parse-as-library -O -target "$arch-apple-macos13.0" \
    DonutAdBlocker.swift UsageAnalytics.swift -o "$stage/DonutAdBlocker-$arch"
done
xcrun lipo -create "$stage/DonutAdBlocker-x86_64" "$stage/DonutAdBlocker-arm64" \
  -output "$app/Contents/MacOS/DonutAdBlocker"
cp manage-hosts.sh domains.txt "$app/Contents/Resources/"
iconset="$stage/AppIcon.iconset"
mkdir "$iconset"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" ../Extension/icons/logo.png --out "$iconset/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size * 2))" "$((size * 2))" ../Extension/icons/logo.png --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$app/Contents/Resources/AppIcon.icns"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.donut.adblocker</string>
  <key>CFBundleName</key><string>Donut AdBlocker</string>
  <key>CFBundleExecutable</key><string>DonutAdBlocker</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict></plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
pkg="$output/donut-adblocker-$version.pkg"
pkgbuild --component "$app" --install-location /Applications --identifier com.donut.adblocker \
  --version "$version" "$pkg"
pkgutil --payload-files "$pkg" | grep -E '(^|/)Contents/MacOS/DonutAdBlocker$'
printf '%s\n' "$version" > "$output/version.txt"
