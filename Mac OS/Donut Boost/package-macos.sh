#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")"
root="$PWD"
output="$root/build"
app="$output/Donut Boost.app"
stage="$(mktemp -d "${TMPDIR:-/tmp}/donut-boost.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT

mkdir -p "$app/Contents/"{MacOS,Resources} "$stage/DonutBoost.iconset"
for arch in arm64 x86_64; do
    xcrun swiftc -O -swift-version 5 -parse-as-library -target "$arch-apple-macos14.0" \
        -sdk "$(xcrun --sdk macosx --show-sdk-path)" \
        Sources/DonutBoost/*.swift -o "$stage/DonutBoost-$arch"
done
xcrun lipo -create "$stage/DonutBoost-arm64" "$stage/DonutBoost-x86_64" -output "$app/Contents/MacOS/DonutBoost"

logo="$root/../../Windows/Donut Boost/Assets/DonutBoostLogo.png"
cp "$logo" "$app/Contents/Resources/DonutBoostLogo.png"
for size in 16 32 128 256 512; do
    sips -z "$size" "$size" "$logo" --out "$stage/DonutBoost.iconset/icon_${size}x${size}.png" >/dev/null
    twice=$((size * 2))
    sips -z "$twice" "$twice" "$logo" --out "$stage/DonutBoost.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$stage/DonutBoost.iconset" -o "$app/Contents/Resources/DonutBoost.icns"
cp Info.plist "$app/Contents/Info.plist"

if [[ -n "${APPLE_SIGNING_IDENTITY:-}" ]]; then
    codesign --force --sign "$APPLE_SIGNING_IDENTITY" --options runtime --timestamp "$app"
else
    codesign --force --sign - "$app"
fi
codesign --verify --strict "$app"

mkdir -p "$stage/dmg"
ditto "$app" "$stage/dmg/Donut Boost.app"
ln -s /Applications "$stage/dmg/Applications"
hdiutil create -volname "Donut Boost" -srcfolder "$stage/dmg" -ov -format UDZO "$output/Donut-Boost-macOS.dmg"
