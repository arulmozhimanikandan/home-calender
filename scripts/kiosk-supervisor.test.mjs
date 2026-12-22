import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function waitFor(predicate) {
    for (let attempt = 0; attempt < 200; attempt++) {
        if (await predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Timed out waiting for the kiosk fixture.');
}

test('supervisor reopens a closed kiosk and pauses for owner maintenance before reopening', async t => {
    const root = await mkdtemp(join(tmpdir(), 'kiosk-supervisor-'));
    const scripts = join(root, 'scripts');
    const bin = join(root, 'bin');
    const home = join(root, 'home');
    const trace = join(root, 'trace');
    const release = join(root, 'release');
    await mkdir(scripts);
    await mkdir(bin);
    await mkdir(home);
    await copyFile(new URL('./supervise-kiosk.sh', import.meta.url), join(scripts, 'supervise-kiosk.sh'));
    await writeFile(join(scripts, 'start-kiosk.sh'), `#!/bin/bash
echo start >> "$TEST_TRACE"
if [[ "$(wc -l < "$TEST_TRACE")" -eq 1 ]]; then exit 0; fi
exec /bin/sleep 120
`);
    await writeFile(join(bin, 'flock'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
    await writeFile(join(bin, 'sleep'), `#!/bin/bash
if [[ "$1" == 300 ]]; then
    echo pause >> "$TEST_TRACE"
    while [[ ! -f "$TEST_RELEASE" ]]; do /bin/sleep 0.05; done
else
    /bin/sleep 0.05
fi
`, { mode: 0o755 });
    const child = spawn('bash', [join(scripts, 'supervise-kiosk.sh')], {
        env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, TEST_TRACE: trace, TEST_RELEASE: release },
        stdio: 'ignore',
    });
    const exited = new Promise(resolve => child.once('exit', resolve));
    t.after(async () => {
        await writeFile(release, '');
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        await exited;
        await rm(root, { recursive: true, force: true });
    });
    const readTrace = async () => {
        try { return await readFile(trace, 'utf8'); } catch (error) {
            if (error.code === 'ENOENT') return '';
            throw error;
        }
    };
    await waitFor(async () => (await readTrace()).split('start').length >= 3);
    const state = join(home, '.local', 'state', 'family-calendar');
    await writeFile(join(state, 'kiosk-maintenance-request'), '');
    await waitFor(async () => (await readTrace()).includes('pause'));
    assert.equal((await readTrace()).split('start').length - 1, 2);
    await writeFile(release, '');
    await waitFor(async () => (await readTrace()).split('start').length >= 4);
});
