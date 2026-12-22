#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != Linux || "$(uname -m)" != aarch64 || "$(id -u)" != 1000 ]]; then
    echo "Run on 64-bit Raspberry Pi OS Desktop as the primary user." >&2
    exit 1
fi
if [[ ! -f "$HOME/.config/family-calendar/kiosk-owner.json" ]]; then
    echo "Set an owner PIN with scripts/set-kiosk-pin.sh first." >&2
    exit 1
fi
if ! command -v flock >/dev/null; then
    echo "flock is required for kiosk supervision." >&2
    exit 1
fi
app_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ ! "$app_dir" =~ ^/[a-zA-Z0-9_./\ -]+$ ]]; then
    echo "The application path contains unsupported characters." >&2
    exit 1
fi
directory="$HOME/.config/autostart"
entry="$directory/family-calendar.desktop"
mkdir -p "$directory"
if [[ -e "$entry" && ! -e "$entry.before-supervision" ]]; then
    cp -- "$entry" "$entry.before-supervision"
fi
temporary="$(mktemp "$directory/.family-calendar.XXXXXX")"
trap 'rm -f -- "$temporary"' EXIT
cat > "$temporary" <<EOF
[Desktop Entry]
Type=Application
Name=Family Calendar
Exec=/usr/bin/env FAMILY_CALENDAR_KIOSK_SUPERVISE=1 /bin/bash "$app_dir/scripts/start-kiosk.sh"
Terminal=false
EOF
mv -- "$temporary" "$entry"
echo "Supervision enabled for Desktop login. Close the current kiosk and log in again or reboot."
