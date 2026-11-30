#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")"
root="$PWD"
output="$root/build"
app="$output/Donut Boost.app"
stage="$(mktemp -d "${TMPDIR:-/tmp}/donut-boost.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
trap 'printf "error: macOS packaging stopped on line %s\n" "$LINENO" >&2' ERR

mkdir -p "$app/Contents/"{MacOS,Resources}
for arch in arm64 x86_64; do
    echo "Compiling Donut Boost for $arch"
    xcrun swiftc -O -swift-version 5 -parse-as-library -target "$arch-apple-macos14.0" \
        -sdk "$(xcrun --sdk macosx --show-sdk-path)" \
        Sources/DonutBoost/*.swift -o "$stage/DonutBoost-$arch"
done
echo "Creating the universal executable"
xcrun lipo -create "$stage/DonutBoost-arm64" "$stage/DonutBoost-x86_64" -output "$app/Contents/MacOS/DonutBoost"

logo="$root/../../Windows/Donut Boost/Assets/DonutBoostLogo.png"
png="$app/Contents/Resources/DonutBoostLogo.png"
# The source artwork contains JPEG data despite its filename.
sips -s format png -z 1024 1024 "$logo" --out "$png"
# Package the 1024x1024 artwork as the ICNS 512pt @2x PNG representation.
/usr/bin/perl -e '
    use strict;
    use warnings;
    open my $source, "<:raw", $ARGV[0] or die $!;
    local $/;
    my $png = <$source>;
    die "Expected a 1024x1024 PNG\n"
        unless substr($png, 0, 8) eq "\x89PNG\r\n\x1a\n"
        && unpack("N", substr($png, 16, 4)) == 1024
        && unpack("N", substr($png, 20, 4)) == 1024;
    open my $icon, ">:raw", $ARGV[1] or die $!;
    print {$icon} pack("a4Na4N", "icns", 16 + length($png), "ic10", 8 + length($png)), $png;
    close $icon or die $!;
' "$png" "$app/Contents/Resources/DonutBoost.icns"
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
echo "Creating the Donut Boost disk image"
hdiutil create -fs HFS+ -volname "Donut Boost" -srcfolder "$stage/dmg" -ov -format UDZO "$output/Donut-Boost-macOS.dmg"
