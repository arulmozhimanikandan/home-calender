import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function fixture(t) {
    const root = mkdtempSync(join(tmpdir(), 'calendar-splash-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const scripts = join(root, 'scripts');
    const assets = join(root, 'assets', 'plymouth');
    const boot = join(root, 'firmware', 'cmdline.txt');
    const theme = join(root, 'system-theme');
    const bin = join(root, 'bin');
    for (const dir of [scripts, assets, join(root, 'firmware'), bin]) mkdirSync(dir, { recursive: true });
    writeFileSync(boot, 'console=tty1 root=PARTUUID=fixture rootwait\n');
    const source = readFileSync(new URL('./setup-boot-splash.sh', import.meta.url), 'utf8')
        .replaceAll('/boot/firmware/cmdline.txt', boot)
        .replaceAll('/boot/cmdline.txt', join(root, 'fallback', 'cmdline.txt'))
        .replaceAll('/usr/share/plymouth/themes/family-calendar', theme);
    writeFileSync(join(scripts, 'setup-boot-splash.sh'), source);
    copyFileSync(new URL('./quiet-boot.mjs', import.meta.url), join(scripts, 'quiet-boot.mjs'));
    for (const name of ['family-calendar.plymouth', 'family-calendar.script']) {
        copyFileSync(new URL(`../assets/plymouth/${name}`, import.meta.url), join(assets, name));
    }
    const stub = (name, body) => writeFileSync(join(bin, name), `#!/bin/bash\nset -eu\n${body}\n`, { mode: 0o755 });
    stub('uname', 'if [[ "$1" == -s ]]; then echo Linux; else echo aarch64; fi');
    stub('id', 'echo 1000');
    stub('sudo', 'if [[ "$1" == apt-get ]]; then exit 0; fi\nexec "$@"');
    stub('plymouth-set-default-theme', `
if [[ $# == 0 ]]; then echo previous-theme; exit 0; fi
echo "$*" >> "$TEST_TRACE"
if [[ "\${TEST_FAIL:-0}" == 1 && "$*" == *family-calendar* ]]; then exit 1; fi`);
    symlinkSync(process.execPath, join(bin, 'node'));
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_TRACE: join(root, 'trace') };
    const run = () => spawnSync('bash', [join(scripts, 'setup-boot-splash.sh')], { cwd: root, env, encoding: 'utf8', timeout: 10000 });
    return { root, boot, theme, env, run };
}

test('splash setup preserves the original boot arguments and creates recoverable backups', t => {
    const f = fixture(t);
    const original = readFileSync(f.boot, 'utf8');
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(f.boot, 'utf8'), original.trimEnd() + ' quiet splash\n');
    assert.equal(readFileSync(`${f.boot}.family-calendar-backup`, 'utf8'), original);
    assert.equal(readFileSync(`${f.boot}.family-calendar-theme-backup`, 'utf8'), 'previous-theme\n');
    assert.equal(existsSync(join(f.theme, 'family-calendar.script')), true);
    assert.match(readFileSync(f.env.TEST_TRACE, 'utf8'), /-R family-calendar/);
    const rerun = f.run();
    assert.equal(rerun.status, 0, rerun.stderr);
    assert.equal(readFileSync(`${f.boot}.family-calendar-backup`, 'utf8'), original);
    assert.equal(readFileSync(f.boot, 'utf8'), original.trimEnd() + ' quiet splash\n');
});

test('failed theme installation restores the previous boot configuration and theme', t => {
    const f = fixture(t);
    const original = readFileSync(f.boot, 'utf8');
    f.env.TEST_FAIL = '1';
    const result = f.run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /attempting to restore/);
    assert.equal(readFileSync(f.boot, 'utf8'), original);
    assert.match(readFileSync(f.env.TEST_TRACE, 'utf8'), /-R previous-theme/);
});
