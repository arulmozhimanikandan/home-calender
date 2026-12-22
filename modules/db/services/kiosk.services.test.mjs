import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createKioskManager } from './kiosk.services.mjs';

function fixture(t) {
    const root = mkdtempSync(join(tmpdir(), 'calendar-kiosk-test-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const pinFile = join(root, 'config', 'owner.json');
    const stateDirectory = join(root, 'state');
    let time = 0;
    let running = true;
    const manager = createKioskManager({ pinFile, stateDirectory, now: () => time, isRunning: () => running });
    return { pinFile, stateDirectory, manager, advance: ms => { time += ms; }, stop: () => { running = false; } };
}

test('owner PIN is hashed, private, cannot be overwritten and gates maintenance requests', t => {
    const f = fixture(t);
    assert.throws(() => f.manager.setPin('abc'), /six-digit/);
    f.manager.setPin('123456');
    assert.equal(statSync(f.pinFile).mode & 0o777, 0o600);
    assert.doesNotMatch(readFileSync(f.pinFile, 'utf8'), /123456/);
    assert.throws(() => f.manager.setPin('654321'), { code: 'EEXIST' });
    assert.throws(() => f.manager.requestMaintenance('654321'), { status: 401 });
    assert.throws(() => f.manager.requestMaintenance('123456'), { status: 503 });
    mkdirSync(f.stateDirectory);
    writeFileSync(join(f.stateDirectory, 'kiosk-supervisor.pid'), '12345');
    f.stop();
    assert.throws(() => f.manager.requestMaintenance('123456'), { status: 503 });
});

test('authenticated maintenance queues once and repeated wrong PINs temporarily lock attempts', t => {
    const f = fixture(t);
    f.manager.setPin('123456');
    mkdirSync(f.stateDirectory);
    writeFileSync(join(f.stateDirectory, 'kiosk-supervisor.pid'), '12345');
    for (let i = 0; i < 5; i++) assert.throws(() => f.manager.requestMaintenance('000000'), { status: 401 });
    assert.throws(() => f.manager.requestMaintenance('123456'), { status: 429 });
    f.advance(15 * 60000);
    f.manager.requestMaintenance('123456');
    assert.equal(statSync(join(f.stateDirectory, 'kiosk-maintenance-request')).mode & 0o777, 0o600);
    assert.throws(() => f.manager.requestMaintenance('123456'), { status: 409 });
});

test('PIN setup accepts private standard input and refuses to replace an existing PIN', t => {
    const root = mkdtempSync(join(tmpdir(), 'kiosk-pin-cli-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const script = fileURLToPath(new URL('../../../scripts/set-kiosk-pin.mjs', import.meta.url));
    const run = pin => spawnSync(process.execPath, [script], {
        input: `${pin}\n`, env: { ...process.env, HOME: root }, encoding: 'utf8',
    });
    const created = run('123456');
    assert.equal(created.status, 0, created.stderr);
    assert.doesNotMatch(created.stdout + created.stderr, /123456/);
    const second = run('654321');
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /already configured/);
});
