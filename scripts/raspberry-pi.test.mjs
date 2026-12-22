import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, existsSync, statSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function fixture(t) {
    const root = mkdtempSync(join(tmpdir(), 'family-calendar-pi-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const app = join(root, 'calendar app');
    const home = join(root, 'home');
    const bin = join(root, 'bin');
    mkdirSync(join(app, 'scripts'), { recursive: true });
    mkdirSync(home);
    mkdirSync(bin);
    for (const file of ['install-raspberry-pi.sh', 'start-kiosk.sh', 'enable-kiosk-supervision.sh']) {
        copyFileSync(new URL(file, import.meta.url), join(app, 'scripts', file));
    }
    const env = {
        ...process.env,
        HOME: home,
        PATH: `${bin}:${process.env.PATH}`,
        TEST_TRACE: join(root, 'trace'),
        TEST_UNIT: join(root, 'calendar.service'),
        TEST_BROWSER: join(root, 'browser-args'),
        TEST_CURL_COUNT: join(root, 'curl-count'),
        TEST_OS: 'Linux',
        TEST_SERVICE_FAIL: '0',
        TEST_CURL_FAILURES: '0',
        WAYLAND_DISPLAY: 'wayland-test',
        DISPLAY: '',
    };
    const stub = (name, body) => {
        const path = join(bin, name);
        rmSync(path, { force: true });
        writeFileSync(path, `#!/bin/bash\nset -eu\n${body}\n`, { mode: 0o755 });
    };
    stub('uname', 'if [[ "${1:-}" == -m ]]; then echo aarch64; else echo "$TEST_OS"; fi');
    stub('id', 'if [[ "$1" == -u ]]; then echo 1000; else echo calendar-test; fi');
    stub('labwc', 'exit 0');
    stub('raspi-config', 'exit 0');
    stub('flock', 'exit 0');
    stub('systemd-analyze', 'echo "systemd-analyze $*" >> "$TEST_TRACE"');
    stub('npm', 'echo "npm $*" >> "$TEST_TRACE"');
    stub('sudo', `
echo "sudo $*" >> "$TEST_TRACE"
if [[ "$1" == tee ]]; then
    if [[ "$2" == /etc/systemd/system/family-calendar.service ]]; then
        cat > "$TEST_UNIT"
    else
        cat > "$TEST_UNIT.$(basename "$2")"
    fi
elif [[ "$1" == systemctl && "$2" == is-active && "$TEST_SERVICE_FAIL" == 1 ]]; then
    exit 1
fi`);
    stub('sleep', 'exit 0');
    stub('chromium', 'printf "%s\\n" "$@" > "$TEST_BROWSER"');
    stub('curl', `
count=0
if [[ -f "$TEST_CURL_COUNT" ]]; then read -r count < "$TEST_CURL_COUNT"; fi
count=$((count + 1))
echo "$count" > "$TEST_CURL_COUNT"
if ((count <= TEST_CURL_FAILURES)); then exit 7; fi`);
    symlinkSync(process.execPath, join(bin, 'node'));
    const run = (file, ...args) => spawnSync('bash', [join(app, 'scripts', file), ...args], {
        cwd: app, env, encoding: 'utf8', timeout: 10000,
    });
    return { root, app, home, bin, env, stub, run };
}

test('Pi setup rejects non-Linux hosts before making changes', t => {
    const f = fixture(t);
    f.env.TEST_OS = 'Darwin';
    const result = f.run('install-raspberry-pi.sh', 'desktop');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /64-bit Raspberry Pi OS/);
    assert.equal(existsSync(f.env.TEST_TRACE), false);
    assert.equal(existsSync(join(f.home, '.config')), false);
});

test('Desktop setup creates user-owned startup and a persistent backend service', t => {
    const f = fixture(t);
    const autostart = join(f.home, '.config', 'autostart');
    mkdirSync(autostart, { recursive: true });
    writeFileSync(join(autostart, 'other.desktop'), 'unrelated startup');
    writeFileSync(join(f.app, '.env'), 'PUBLIC_TEST_SETTING=value', { mode: 0o644 });
    const result = f.run('install-raspberry-pi.sh', 'desktop');
    assert.equal(result.status, 0, result.stderr);
    const unit = readFileSync(f.env.TEST_UNIT, 'utf8');
    assert.ok(unit.includes(`\nWorkingDirectory=${f.app}\n`));
    assert.ok(unit.includes(`ExecStart="${join(f.bin, 'node')}" --env-file-if-exists=.env server.mjs`));
    assert.match(unit, /User=calendar-test/);
    assert.match(unit, /Restart=on-failure/);
    assert.match(unit, /Environment=FAMILY_CALENDAR_WEB_UPDATES=1/);
    const worker = readFileSync(`${f.env.TEST_UNIT}.family-calendar-update.service`, 'utf8');
    assert.match(worker, /Type=oneshot/);
    assert.match(worker, /User=calendar-test/);
    assert.match(worker, /Environment=FAMILY_CALENDAR_UPDATE_SERVICE=1/);
    assert.ok(worker.includes(`\nWorkingDirectory=${f.home}\n`));
    assert.ok(worker.includes(`${f.app}/scripts/update-worker.mjs`));
    const watcher = readFileSync(`${f.env.TEST_UNIT}.family-calendar-update.path`, 'utf8');
    assert.ok(watcher.includes(`\nPathExists=${f.home}/.local/state/family-calendar/update-request.json\n`));
    const rule = readFileSync(`${f.env.TEST_UNIT}.49-family-calendar.rules`, 'utf8');
    assert.match(rule, /action\.lookup\("unit"\) === "family-calendar\.service"/);
    assert.match(rule, /subject\.user === "calendar-test"/);
    assert.doesNotMatch(rule, /ALL|sudoers/);
    assert.equal(statSync(join(f.app, '.env')).mode & 0o777, 0o600);
    const entry = readFileSync(join(autostart, 'family-calendar.desktop'), 'utf8');
    assert.ok(entry.includes(`Exec=/bin/bash "${f.app}/scripts/start-kiosk.sh"`));
    assert.equal(readFileSync(join(autostart, 'other.desktop'), 'utf8'), 'unrelated startup');
    assert.match(readFileSync(f.env.TEST_TRACE, 'utf8'), /do_boot_behaviour B4/);
    const trace = readFileSync(f.env.TEST_TRACE, 'utf8');
    assert.ok(trace.includes('systemd-analyze verify /etc/systemd/system/family-calendar.service /etc/systemd/system/family-calendar-update.service /etc/systemd/system/family-calendar-update.path'));
    assert.ok(trace.indexOf('systemd-analyze verify') < trace.indexOf('sudo systemctl daemon-reload'));
});

test('Invalid systemd units stop setup before restarting the backend or enabling auto-login', t => {
    const f = fixture(t);
    f.stub('systemd-analyze', 'echo "WorkingDirectory path is not absolute" >&2; exit 1');
    const result = f.run('install-raspberry-pi.sh', 'desktop');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /WorkingDirectory path is not absolute/);
    assert.doesNotMatch(readFileSync(f.env.TEST_TRACE, 'utf8'), /systemctl (daemon-reload|restart)|do_boot_behaviour/);
    assert.equal(existsSync(join(f.home, '.config', 'autostart', 'family-calendar.desktop')), false);
});

test('Desktop supervision requires a PIN, preserves the launcher backup and survives installer reruns', t => {
    const f = fixture(t);
    const missing = f.run('enable-kiosk-supervision.sh');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Set an owner PIN/);
    const config = join(f.home, '.config', 'family-calendar');
    const autostart = join(f.home, '.config', 'autostart');
    mkdirSync(config, { recursive: true });
    mkdirSync(autostart, { recursive: true });
    writeFileSync(join(config, 'kiosk-owner.json'), '{}');
    const entry = join(autostart, 'family-calendar.desktop');
    writeFileSync(entry, 'previous calendar launcher\n');
    const enabled = f.run('enable-kiosk-supervision.sh');
    assert.equal(enabled.status, 0, enabled.stderr);
    assert.match(readFileSync(entry, 'utf8'), /FAMILY_CALENDAR_KIOSK_SUPERVISE=1/);
    assert.equal(readFileSync(`${entry}.before-supervision`, 'utf8'), 'previous calendar launcher\n');
    const rerun = f.run('install-raspberry-pi.sh', 'desktop');
    assert.equal(rerun.status, 0, rerun.stderr);
    assert.match(readFileSync(entry, 'utf8'), /FAMILY_CALENDAR_KIOSK_SUPERVISE=1/);
    assert.equal(readFileSync(`${entry}.before-supervision`, 'utf8'), 'previous calendar launcher\n');
});

test('Lite setup preserves login configuration and updates its own startup block on rerun', t => {
    const f = fixture(t);
    const login = join(f.home, '.bash_profile');
    writeFileSync(login, 'export EXISTING=value\n# Family calendar kiosk\nold-launcher\n# End family calendar kiosk\n');
    for (let attempt = 0; attempt < 2; attempt++) {
        const result = f.run('install-raspberry-pi.sh', 'lite');
        assert.equal(result.status, 0, result.stderr);
    }
    const content = readFileSync(login, 'utf8');
    assert.match(content, /export EXISTING=value/);
    assert.doesNotMatch(content, /old-launcher/);
    assert.equal(content.match(/^# Family calendar kiosk$/gm).length, 1);
    assert.ok(content.includes(`exec dbus-run-session -- cage -s -- /bin/bash "${f.app}/scripts/start-kiosk.sh"`));
    assert.match(content, /"\$\(tty\)" = \/dev\/tty1/);
    assert.equal(spawnSync('bash', ['-n', login]).status, 0);
    const trace = readFileSync(f.env.TEST_TRACE, 'utf8');
    assert.match(trace, /install -y .*cage/);
    assert.match(trace, /do_boot_behaviour B2/);
    assert.equal(existsSync(join(f.home, '.config', 'autostart', 'family-calendar.desktop')), false);
});

test('Failed backend startup is explicit and does not enable display auto-login', t => {
    const f = fixture(t);
    f.env.TEST_SERVICE_FAIL = '1';
    const result = f.run('install-raspberry-pi.sh', 'desktop');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Calendar backend did not start/);
    assert.doesNotMatch(readFileSync(f.env.TEST_TRACE, 'utf8'), /do_boot_behaviour/);
    assert.equal(existsSync(join(f.home, '.config', 'autostart', 'family-calendar.desktop')), false);
});

test('Kiosk waits for readiness and selects Wayland or X11 without weakening Chromium isolation', t => {
    const f = fixture(t);
    f.env.TEST_CURL_FAILURES = '2';
    for (const platform of ['wayland', 'x11']) {
        rmSync(f.env.TEST_CURL_COUNT, { force: true });
        f.env.WAYLAND_DISPLAY = platform === 'wayland' ? 'wayland-test' : '';
        f.env.DISPLAY = platform === 'x11' ? ':0' : '';
        const result = f.run('start-kiosk.sh');
        assert.equal(result.status, 0, result.stderr);
        assert.equal(Number(readFileSync(f.env.TEST_CURL_COUNT, 'utf8')), 3);
        const args = readFileSync(f.env.TEST_BROWSER, 'utf8').trim().split('\n');
        assert.ok(args.includes('--kiosk'));
        assert.ok(args.includes('--start-maximized'));
        assert.ok(args.includes('--start-fullscreen'));
        assert.ok(args.includes(`--ozone-platform=${platform}`));
        assert.ok(args.includes(`--user-data-dir=${f.home}/.local/share/family-calendar/chromium`));
        assert.ok(args.includes('http://localhost:3000/'));
        assert.doesNotMatch(args.join(' '), /--no-sandbox|--disable-web-security/);
        assert.equal(statSync(join(f.home, '.local', 'share', 'family-calendar', 'chromium')).mode & 0o777, 0o700);
    }
});

test('Unavailable display or backend prevents Chromium from launching', t => {
    const f = fixture(t);
    f.env.WAYLAND_DISPLAY = '';
    const noDisplay = f.run('start-kiosk.sh');
    assert.equal(noDisplay.status, 1);
    assert.match(noDisplay.stderr, /No display session/);
    assert.equal(existsSync(f.env.TEST_BROWSER), false);
    f.env.WAYLAND_DISPLAY = 'wayland-test';
    f.env.TEST_CURL_FAILURES = '1000';
    const unavailable = f.run('start-kiosk.sh');
    assert.equal(unavailable.status, 1);
    assert.match(unavailable.stderr, /Calendar server unavailable/);
    assert.equal(existsSync(f.env.TEST_BROWSER), false);
});

test('supervised kiosk refuses to start without an owner PIN', t => {
    const f = fixture(t);
    f.env.FAMILY_CALENDAR_KIOSK_SUPERVISE = '1';
    const result = f.run('start-kiosk.sh');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Owner PIN is not configured/);
    assert.equal(existsSync(f.env.TEST_BROWSER), false);
});

test('Node runtime checksum failure prevents extraction and service installation', t => {
    const f = fixture(t);
    f.stub('node', 'exit 1');
    f.stub('curl', `
url=""
output=""
while (($#)); do
    if [[ "$1" == --output ]]; then output="$2"; shift 2
    elif [[ "$1" == https:* ]]; then url="$1"; shift
    else shift
    fi
done
if [[ "$url" == */SHASUMS256.txt ]]; then
    printf '%064d  node-v24.0.0-linux-arm64.tar.xz\\n' 0 > "$output"
else
    echo "untrusted download" > "$output"
fi`);
    f.stub('sha256sum', 'echo "checksum verification failed" >&2; exit 1');
    f.stub('tar', 'echo "unexpected extraction" >> "$TEST_TRACE"; exit 1');
    const result = f.run('install-raspberry-pi.sh', 'lite');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /checksum verification failed/);
    assert.doesNotMatch(readFileSync(f.env.TEST_TRACE, 'utf8'), /unexpected extraction/);
    assert.equal(existsSync(f.env.TEST_UNIT), false);
});
