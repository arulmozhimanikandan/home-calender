#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if ! command -v flock >/dev/null; then
    echo "flock is required for kiosk supervision." >&2
    exit 1
fi
state="$HOME/.local/state/family-calendar"
mkdir -p "$state"
chmod 700 "$state"
exec 9>"$state/kiosk-supervisor.lock"
if ! flock -n 9; then
    echo "A calendar kiosk supervisor is already running." >&2
    exit 1
fi
umask 077
rm -f -- "$state/kiosk-maintenance-request"
echo "$$" > "$state/kiosk-supervisor.pid"
child=""
pause=""
cleanup() {
    if [[ -n "$pause" ]] && kill -0 "$pause" 2>/dev/null; then
        kill "$pause"
        wait "$pause" || true
    fi
    if [[ -n "$child" ]] && kill -0 "$child" 2>/dev/null; then
        kill "$child"
        wait "$child" || true
    fi
    rm -f -- "$state/kiosk-supervisor.pid"
}
trap cleanup EXIT
trap 'exit 0' INT TERM

while true; do
    FAMILY_CALENDAR_SUPERVISED=1 bash "$script_dir/start-kiosk.sh" 9>&- &
    child=$!
    maintenance=false
    while kill -0 "$child" 2>/dev/null; do
        if [[ -f "$state/kiosk-maintenance-request" ]]; then
            rm -- "$state/kiosk-maintenance-request"
            maintenance=true
            kill "$child" 2>/dev/null || true
            for ((attempt = 0; attempt < 10; attempt++)); do
                if ! kill -0 "$child" 2>/dev/null; then break; fi
                sleep 1
            done
            if kill -0 "$child" 2>/dev/null; then kill -KILL "$child" 2>/dev/null || true; fi
            break
        fi
        sleep 1
    done
    wait "$child" || true
    child=""
    if [[ "$maintenance" == true ]]; then
        echo "Owner maintenance: kiosk will reopen in five minutes."
        sleep 300 &
        pause=$!
        wait "$pause" || true
        pause=""
    else
        echo "Kiosk closed; reopening shortly." >&2
        sleep 2
    fi
done
