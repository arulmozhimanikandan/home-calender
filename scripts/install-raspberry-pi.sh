#!/usr/bin/env bash
set -euo pipefail

mode="${1:-}"
if [[ $# != 1 || ( "$mode" != desktop && "$mode" != lite ) ]]; then
    echo "Usage: bash scripts/install-raspberry-pi.sh desktop|lite" >&2
    exit 1
fi
if [[ "$(uname -s)" != Linux || "$(uname -m)" != aarch64 ]]; then
    echo "Use a 64-bit Raspberry Pi OS Desktop or Lite installation." >&2
    exit 1
fi
if [[ "$(id -u)" != 1000 ]]; then
    echo "Run as the primary Raspberry Pi user (UID 1000), not with sudo." >&2
    exit 1
fi
if ! command -v raspi-config >/dev/null; then
    echo "raspi-config is missing; this installer requires Raspberry Pi OS." >&2
    exit 1
fi

app_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ ! "$app_dir" =~ ^/[a-zA-Z0-9_./\ -]+$ || ! "$HOME" =~ ^/[a-zA-Z0-9_./\ -]+$ ]]; then
    echo "Use an installation path and home directory with letters, numbers, spaces, /, ., _, or -." >&2
    exit 1
fi
user="$(id -un)"
if [[ ! "$user" =~ ^[a-zA-Z0-9_-]+$ ]]; then
    echo "The service user name contains unsupported characters." >&2
    exit 1
fi
if [[ "$mode" == desktop ]] && ! command -v labwc >/dev/null && ! command -v startlxde-pi >/dev/null; then
    echo "No Raspberry Pi desktop found. Use lite mode for Raspberry Pi OS Lite." >&2
    exit 1
fi

packages=(chromium curl ca-certificates xz-utils polkitd)
if [[ "$mode" == lite ]]; then
    packages+=(cage dbus-user-session dbus)
fi
sudo apt-get update
sudo apt-get install -y "${packages[@]}"

download_dir=""
archive=""
login_config=""
cleanup() {
    if [[ -n "$download_dir" ]]; then
        rm -f -- "$download_dir/SHASUMS256.txt" "$download_dir/checksum.txt"
        if [[ -n "$archive" ]]; then
            rm -f -- "$download_dir/$archive"
        fi
        rmdir -- "$download_dir"
    fi
    if [[ -n "$login_config" ]]; then
        rm -f -- "$login_config"
    fi
}
trap cleanup EXIT

if command -v node >/dev/null && command -v npm >/dev/null &&
    node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 13) ? 0 : 1)'; then
    node_bin="$(command -v node)"
else
    echo "Installing a private Node.js 24 LTS runtime; Raspberry Pi OS may ship an older Node."
    download_dir="$(mktemp -d)"
    base_url=https://nodejs.org/dist/latest-v24.x
    curl --fail --show-error --silent --proto '=https' --tlsv1.2 \
        "$base_url/SHASUMS256.txt" --output "$download_dir/SHASUMS256.txt"
    if ! checksum_line="$(awk '$2 ~ /^node-v24\.[0-9]+\.[0-9]+-linux-arm64\.tar\.xz$/ { print; count++ } END { if (count != 1) exit 1 }' "$download_dir/SHASUMS256.txt")"; then
        echo "The Node.js manifest must contain exactly one ARM64 archive." >&2
        exit 1
    fi
    read -r checksum archive <<< "$checksum_line"
    if [[ ! "$checksum" =~ ^[a-f0-9]{64}$ ]]; then
        echo "Invalid Node.js checksum manifest." >&2
        exit 1
    fi
    curl --fail --show-error --silent --proto '=https' --tlsv1.2 \
        "$base_url/$archive" --output "$download_dir/$archive"
    printf '%s  %s\n' "$checksum" "$archive" > "$download_dir/checksum.txt"
    (cd -- "$download_dir" && sha256sum --check checksum.txt)
    runtime_dir="$HOME/.local/share/family-calendar/${archive%.tar.xz}"
    mkdir -p "$runtime_dir"
    tar -xJf "$download_dir/$archive" -C "$runtime_dir" --strip-components=1
    node_bin="$runtime_dir/bin/node"
fi

export PATH="$(dirname -- "$node_bin"):$PATH"
"$node_bin" --input-type=module -e 'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(":memory:"); db.close();'
(cd -- "$app_dir" && npm ci --omit=dev)
if [[ -f "$app_dir/.env" ]]; then
    chmod 600 "$app_dir/.env"
fi

printf '%s\n' \
    '[Unit]' \
    'Description=Family calendar local server' \
    'After=network.target' \
    '' \
    '[Service]' \
    'Type=simple' \
    "User=$user" \
    "WorkingDirectory=$app_dir" \
    "ExecStart=\"$node_bin\" --env-file-if-exists=.env server.mjs" \
    'Environment=NODE_ENV=production' \
    'Environment=FAMILY_CALENDAR_WEB_UPDATES=1' \
    'Restart=on-failure' \
    'RestartSec=5' \
    'UMask=0077' \
    'NoNewPrivileges=true' \
    '' \
    '[Install]' \
    'WantedBy=multi-user.target' |
    sudo tee /etc/systemd/system/family-calendar.service >/dev/null

printf '%s\n' \
    '[Unit]' \
    'Description=Family calendar signed update worker' \
    'After=network.target' \
    '' \
    '[Service]' \
    'Type=oneshot' \
    "User=$user" \
    "WorkingDirectory=$HOME" \
    "ExecStart=\"$node_bin\" \"$app_dir/scripts/update-worker.mjs\"" \
    'Environment=FAMILY_CALENDAR_UPDATE_SERVICE=1' \
    "Environment=\"HOME=$HOME\"" \
    'UMask=0077' \
    'NoNewPrivileges=true' \
    'TimeoutStartSec=30min' |
    sudo tee /etc/systemd/system/family-calendar-update.service >/dev/null

mkdir -p "$HOME/.local/state/family-calendar"
chmod 700 "$HOME/.local/state/family-calendar"
printf '%s\n' \
    '[Unit]' \
    'Description=Watch for confirmed calendar update requests' \
    '' \
    '[Path]' \
    "PathExists=$HOME/.local/state/family-calendar/update-request.json" \
    'Unit=family-calendar-update.service' \
    '' \
    '[Install]' \
    'WantedBy=multi-user.target' |
    sudo tee /etc/systemd/system/family-calendar-update.path >/dev/null

sudo install -d -m 755 /etc/polkit-1/rules.d
cat <<EOF | sudo tee /etc/polkit-1/rules.d/49-family-calendar.rules >/dev/null
polkit.addRule(function(action, subject) {
    if (subject.user === "$user" &&
        action.id === "org.freedesktop.systemd1.manage-units" &&
        action.lookup("unit") === "family-calendar.service" &&
        (action.lookup("verb") === "start" || action.lookup("verb") === "stop")) {
        return polkit.Result.YES;
    }
});
EOF
systemd-analyze verify \
    /etc/systemd/system/family-calendar.service \
    /etc/systemd/system/family-calendar-update.service \
    /etc/systemd/system/family-calendar-update.path
sudo systemctl daemon-reload
sudo systemctl enable family-calendar.service
sudo systemctl restart family-calendar.service
if ! sudo systemctl is-active --quiet family-calendar.service; then
    echo "Calendar backend did not start. Check: journalctl -u family-calendar.service" >&2
    exit 1
fi

if [[ "$mode" == desktop ]]; then
    mkdir -p "$HOME/.config/autostart"
    kiosk_exec="/bin/bash \"$app_dir/scripts/start-kiosk.sh\""
    if [[ -f "$HOME/.config/autostart/family-calendar.desktop" ]] &&
        grep -Fq 'FAMILY_CALENDAR_KIOSK_SUPERVISE=1' "$HOME/.config/autostart/family-calendar.desktop"; then
        kiosk_exec="/usr/bin/env FAMILY_CALENDAR_KIOSK_SUPERVISE=1 $kiosk_exec"
    fi
    cat > "$HOME/.config/autostart/family-calendar.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Family Calendar
Exec=$kiosk_exec
Terminal=false
EOF
    sudo raspi-config nonint do_boot_behaviour B4
else
    if [[ -f "$HOME/.bash_profile" ]]; then
        login_file="$HOME/.bash_profile"
    elif [[ -f "$HOME/.bash_login" ]]; then
        login_file="$HOME/.bash_login"
    else
        login_file="$HOME/.profile"
    fi
    login_config="$(mktemp)"
    if [[ -f "$login_file" ]]; then
        awk '
            /^# Family calendar kiosk$/ { skipping = 1; next }
            /^# End family calendar kiosk$/ { skipping = 0; next }
            !skipping { print }
            END { if (skipping) { print "Incomplete calendar startup block." > "/dev/stderr"; exit 1 } }
        ' "$login_file" > "$login_config"
    fi
    cat >> "$login_config" <<EOF

# Family calendar kiosk
if [ -z "\${DISPLAY:-}" ] && [ -z "\${WAYLAND_DISPLAY:-}" ] && [ "\$(tty)" = /dev/tty1 ]; then
    setterm --blank 0
    exec dbus-run-session -- cage -s -- /bin/bash "$app_dir/scripts/start-kiosk.sh"
fi
# End family calendar kiosk
EOF
    cat "$login_config" > "$login_file"
    sudo raspi-config nonint do_boot_behaviour B2
fi
sudo raspi-config nonint do_blanking 1
sudo systemctl enable --now family-calendar-update.path

echo "Installed for $user in $app_dir."
echo "Reboot the Pi to start the full-screen calendar. Enable SSH first for maintenance."
echo "Server logs: journalctl -u family-calendar.service -f"
echo "In-app updates need the trusted release public key. Update logs: journalctl -u family-calendar-update.service"
