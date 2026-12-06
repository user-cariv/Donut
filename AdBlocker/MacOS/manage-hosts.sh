#!/bin/sh
set -eu

action=${1:-}
case "$action" in on|off|uninstall) ;; *) exit 2 ;; esac
[ "$(/usr/bin/id -u)" -eq 0 ] || exit 2

hosts=/private/etc/hosts
begin='# BEGIN Donut AdBlocker (com.donut.adblocker)'
end='# END Donut AdBlocker (com.donut.adblocker)'
lock=/private/var/run/com.donut.adblocker.hosts.lock
tmp=
if ! /bin/mkdir "$lock" 2>/dev/null; then
    echo 'Another Donut AdBlocker hosts-file operation is running.' >&2
    exit 1
fi
cleanup() {
    [ -z "$tmp" ] || /bin/rm -f "$tmp"
    /bin/rmdir "$lock"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

if [ ! -f "$hosts" ] || [ -L "$hosts" ]; then
    echo 'Expected a regular macOS hosts file.' >&2
    exit 1
fi
tmp=$(/usr/bin/mktemp /private/etc/.donut-adblocker.XXXXXX)
/bin/cp -p "$hosts" "$tmp"
/usr/bin/awk -v begin="$begin" -v end="$end" '
    $0 == begin { if (inside) { invalid = 1; exit }; inside = 1; next }
    $0 == end { if (!inside) { invalid = 1; exit }; inside = 0; next }
    !inside { print }
    END { if (inside || invalid) exit 1 }
' "$hosts" > "$tmp"

if [ "$action" = on ]; then
    printf '%s\n' "$begin" >> "$tmp"
    /usr/bin/awk '/^[a-z0-9][a-z0-9.-]*\.[a-z]+$/ { print "0.0.0.0 " $0 }' "$(/usr/bin/dirname "$0")/domains.txt" >> "$tmp"
    printf '%s\n' "$end" >> "$tmp"
fi

if ! /usr/bin/cmp -s "$tmp" "$hosts"; then
    /bin/mv -f "$tmp" "$hosts"
    tmp=
    /usr/bin/dscacheutil -flushcache || true
    /usr/bin/killall -HUP mDNSResponder || true
fi

if [ "$action" = uninstall ]; then
    app='/Applications/Donut AdBlocker.app'
    if [ -e "$app" ]; then
        if [ -L "$app" ] || [ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Contents/Info.plist")" != com.donut.adblocker ]; then
            echo 'The app in Applications does not match Donut AdBlocker.' >&2
            exit 1
        fi
        /bin/rm -rf "$app"
    fi
    /usr/sbin/pkgutil --forget com.donut.adblocker >/dev/null 2>&1 || true
fi
