#!/usr/bin/env bash
set -euo pipefail

if [[ ! -t 0 ]]; then
    echo "Run this command interactively to set the owner PIN." >&2
    exit 1
fi
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
read -rs -p "Choose a six-digit owner PIN: " pin
echo
read -rs -p "Enter the PIN again: " confirmation
echo
if [[ ! "$pin" =~ ^[0-9]{6}$ || "$pin" != "$confirmation" ]]; then
    echo "PINs must match and contain exactly six digits." >&2
    exit 1
fi
printf '%s\n' "$pin" | node "$script_dir/set-kiosk-pin.mjs"
unset pin confirmation
