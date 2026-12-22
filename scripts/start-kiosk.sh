#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != Linux ]]; then
    echo "The kiosk launcher requires Linux with a graphical session." >&2
    exit 1
fi
if ! command -v curl >/dev/null; then
    echo "curl is missing. Run the Raspberry Pi installer first." >&2
    exit 1
fi

if command -v chromium >/dev/null; then
    browser="$(command -v chromium)"
elif command -v chromium-browser >/dev/null; then
    browser="$(command -v chromium-browser)"
else
    echo "Chromium is missing. Run the Raspberry Pi installer first." >&2
    exit 1
fi

if [[ -n "${WAYLAND_DISPLAY:-}" ]]; then
    platform=wayland
elif [[ -n "${DISPLAY:-}" ]]; then
    platform=x11
else
    echo "No display session found. Run from the Desktop or inside Cage on Lite." >&2
    exit 1
fi

echo "Waiting for the calendar at http://localhost:3000..."
ready=false
for ((attempt = 1; attempt <= 60; attempt++)); do
    if curl --fail --silent --max-time 2 http://localhost:3000/ >/dev/null 2>&1; then
        ready=true
        break
    fi
    sleep 1
done
if [[ "$ready" != true ]]; then
    echo "Calendar server unavailable. Check: journalctl -u family-calendar.service" >&2
    exit 1
fi

browser_data="$HOME/.local/share/family-calendar/chromium"
mkdir -p "$browser_data"
chmod 700 "$browser_data"

exec "$browser" \
    --kiosk \
    --start-maximized \
    --start-fullscreen \
    --no-first-run \
    --no-default-browser-check \
    --noerrdialogs \
    --disable-session-crashed-bubble \
    "--ozone-platform=$platform" \
    "--user-data-dir=$browser_data" \
    http://localhost:3000/
