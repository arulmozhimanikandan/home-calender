#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != Linux || "$(uname -m)" != aarch64 || "$(id -u)" != 1000 ]]; then
    echo "Run on 64-bit Raspberry Pi OS as the primary Pi user, not root." >&2
    exit 1
fi
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
app_dir="$(cd -- "$script_dir/.." && pwd)"
if [[ -f /boot/firmware/cmdline.txt ]]; then
    cmdline="$(readlink -f /boot/firmware/cmdline.txt)"
elif [[ -f /boot/cmdline.txt ]]; then
    cmdline="$(readlink -f /boot/cmdline.txt)"
else
    echo "Cannot locate the Raspberry Pi boot command line." >&2
    exit 1
fi
temporary="$(mktemp -d)"
changed=false
old_theme=""
cleanup() {
    status=$?
    if [[ $status != 0 && "$changed" == true ]]; then
        echo "Splash setup failed; attempting to restore the previous boot configuration." >&2
        sudo cp -- "$temporary/original" "$cmdline" || echo "ERROR: Restore $cmdline manually from $cmdline.family-calendar-backup." >&2
        sudo plymouth-set-default-theme -R "$old_theme" || echo "ERROR: Restore the previous Plymouth theme and rebuild initramfs manually." >&2
    fi
    rm -f -- "$temporary/original" "$temporary/proposed"
    rmdir -- "$temporary"
}
trap cleanup EXIT

cp -- "$cmdline" "$temporary/original"
node "$script_dir/quiet-boot.mjs" "$temporary/original" "$temporary/proposed"
sudo apt-get update
sudo apt-get install -y plymouth plymouth-themes plymouth-label fonts-dejavu-core
old_theme="$(plymouth-set-default-theme)"
if [[ ! "$old_theme" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]]; then
    echo "Could not determine the current Plymouth theme. No boot configuration was changed." >&2
    exit 1
fi
if [[ -e "$cmdline.family-calendar-backup" || -e "$cmdline.family-calendar-theme-backup" ]]; then
    if [[ ! -f "$cmdline.family-calendar-backup" || ! -f "$cmdline.family-calendar-theme-backup" ]]; then
        echo "Incomplete existing splash backup. Inspect it before continuing." >&2
        exit 1
    fi
else
    sudo cp -- "$cmdline" "$cmdline.family-calendar-backup"
    printf '%s\n' "$old_theme" | sudo tee "$cmdline.family-calendar-theme-backup" >/dev/null
fi
if [[ -e "$cmdline.family-calendar-new" ]]; then
    echo "A previous temporary boot file exists; inspect it before continuing." >&2
    exit 1
fi
sudo install -d -m 755 /usr/share/plymouth/themes/family-calendar
sudo install -m 644 "$app_dir/assets/plymouth/family-calendar.plymouth" /usr/share/plymouth/themes/family-calendar/family-calendar.plymouth
sudo install -m 644 "$app_dir/assets/plymouth/family-calendar.script" /usr/share/plymouth/themes/family-calendar/family-calendar.script
sudo cp -- "$temporary/proposed" "$cmdline.family-calendar-new"
changed=true
sudo mv -- "$cmdline.family-calendar-new" "$cmdline"
sudo plymouth-set-default-theme -R family-calendar
changed=false
echo "Family Calendar splash installed. Reboot to test it."
echo "Boot command line backup: $cmdline.family-calendar-backup"
echo "Previous Plymouth theme: $(cat "$cmdline.family-calendar-theme-backup")"
