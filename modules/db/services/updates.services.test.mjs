import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUpdateManager } from './updates.services.mjs';
import { readJob, queueJob, writeJob, finishJob, pendingJob } from '../../../scripts/update-job.mjs';
import { runWorker } from '../../../scripts/update-worker.mjs';

async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), 'calendar-web-update-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(join(root, 'package.json'), '{"version":"1.0.0"}');
    const publicKeyPath = join(root, 'public.pem');
    const { publicKey } = generateKeyPairSync('ed25519');
    await writeFile(publicKeyPath, publicKey.export({ type: 'spki', format: 'pem' }));
    const manifest = { format: 1, repository: 'arulmozhimanikandan/home-calender', version: '1.1.0', archive: 'family-calendar-1.1.0.tar.gz', sha256: 'a'.repeat(64), bytes: 42 };
    const stateDirectory = join(root, 'state');
    const options = {
        appRoot: root, stateDirectory, publicKeyPath, canInstall: () => true,
        findRelease: async () => ({ manifest }),
    };
    return { root, manifest, stateDirectory, options, manager: createUpdateManager(options) };
}

test('signed update checks create profile-bound, expiring, single-use install confirmations', async t => {
    const f = await fixture(t);
    const checked = await f.manager.check(1);
    assert.equal(checked.available, true);
    assert.equal(checked.current_version, '1.0.0');
    assert.match(checked.confirmation, /^[a-f0-9]{64}$/);
    await assert.rejects(f.manager.install(2, checked.confirmation), error => error.status === 409);
    await assert.rejects(f.manager.install(1, 'user-supplied-version'), error => error.status === 409);
    const job = await f.manager.install(1, checked.confirmation);
    assert.equal(job.version, '1.1.0');
    assert.equal((await pendingJob(f.stateDirectory)).manifest.sha256, f.manifest.sha256);
    await assert.rejects(f.manager.install(1, checked.confirmation), error => error.status === 409);
    const progress = await f.manager.progress(job.token);
    assert.deepEqual(Object.keys(progress).sort(), ['message', 'state', 'version']);
    assert.equal(progress.state, 'queued');
    await assert.rejects(f.manager.progress('b'.repeat(64)), error => error.status === 404);
    assert.equal((await stat(join(f.stateDirectory, 'update-request.json'))).mode & 0o777, 0o600);
});

test('expired confirmations, missing trust and unavailable Pi configuration never queue jobs', async t => {
    const f = await fixture(t);
    const checked = await f.manager.check(1);
    const now = Date.now.bind(Date);
    const clock = t.mock.method(Date, 'now', () => now() + 11 * 60000);
    await assert.rejects(f.manager.install(1, checked.confirmation), error => error.status === 409);
    clock.mock.restore();
    const disabled = createUpdateManager({ ...f.options, canInstall: () => false });
    assert.equal((await disabled.check(1)).confirmation, null);
    await assert.rejects(disabled.install(1, checked.confirmation), error => error.status === 503);
    await rm(f.options.publicKeyPath);
    assert.equal((await f.manager.status()).configured, false);
    await assert.rejects(f.manager.check(1), /trusted release public key/);
    assert.equal(await pendingJob(f.stateDirectory), null);
});

test('failed remote checks and non-newer releases cannot offer installation', async t => {
    const f = await fixture(t);
    const offline = createUpdateManager({ ...f.options, findRelease: async () => { throw new Error('Offline'); } });
    await assert.rejects(offline.check(1), /Offline/);
    const old = createUpdateManager({ ...f.options, findRelease: async () => ({ manifest: { ...f.manifest, version: '1.0.0' } }) });
    assert.equal((await old.check(1)).confirmation, null);
    assert.equal((await old.check(1)).available, false);
    assert.equal(await pendingJob(f.stateDirectory), null);
});

test('atomic request queue prevents concurrent installations, even after backend restart', async t => {
    const f = await fixture(t);
    const restarted = createUpdateManager(f.options);
    const a = await f.manager.check(1);
    const b = await restarted.check(2);
    const results = await Promise.allSettled([f.manager.install(1, a.confirmation), restarted.install(2, b.confirmation)]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.find(result => result.status === 'rejected').reason.status, 409);
    await assert.rejects(restarted.check(2), error => error.status === 409);
});

test('simultaneous release checks are rejected before asynchronous queue inspection', async t => {
    const f = await fixture(t);
    const results = await Promise.allSettled([f.manager.check(1), f.manager.check(2)]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.find(result => result.status === 'rejected').reason.status, 409);
    assert.equal((await f.manager.check(2)).available, true);
});

test('worker revalidates the confirmed manifest, reports durable progress and survives application replacement', async t => {
    const f = await fixture(t);
    const checked = await f.manager.check(1);
    await f.manager.install(1, checked.confirmation);
    const result = await runWorker({
        directory: f.stateDirectory,
        updater: async (action, confirmed, appRoot, options) => {
            assert.equal(action, 'install');
            assert.equal(confirmed, true);
            assert.equal(options.serviceMode, true);
            assert.deepEqual(options.expectedManifest, f.manifest);
            await options.report('installing', 'Updating fixture.');
            assert.equal((await readJob(f.stateDirectory)).state, 'installing');
            return { version: '1.1.0' };
        },
    });
    assert.equal(result, undefined);
    assert.equal(await pendingJob(f.stateDirectory), null);
    const restarted = createUpdateManager(f.options);
    assert.equal((await restarted.progress(checked.confirmation)).state, 'complete');
    assert.equal((await restarted.status()).pending, false);
});

test('failed workers report failure without exposing internal paths, and release the request slot', async t => {
    const f = await fixture(t);
    const token = 'c'.repeat(64);
    await queueJob({ token, manifest: f.manifest }, f.stateDirectory);
    await assert.rejects(runWorker({
        directory: f.stateDirectory,
        updater: async () => { throw new Error('Internal path /private/fixture'); },
    }), /Internal path/);
    const progress = await f.manager.progress(token);
    assert.equal(progress.state, 'failed');
    assert.doesNotMatch(progress.message, /\/private/);
    assert.equal(await pendingJob(f.stateDirectory), null);
    assert.equal((await stat(join(f.stateDirectory, 'update-status.json'))).mode & 0o777, 0o600);
    assert.match(await readFile(join(f.stateDirectory, 'update-status.json'), 'utf8'), /failed/);
});

test('queued job takes precedence over an older completed status and terminal state persists', async t => {
    const f = await fixture(t);
    await mkdir(f.stateDirectory);
    await writeJob({ token: 'a'.repeat(64), version: '1.0.0', state: 'complete', message: 'Old job' }, f.stateDirectory);
    await queueJob({ token: 'b'.repeat(64), manifest: f.manifest }, f.stateDirectory);
    assert.equal((await readJob(f.stateDirectory)).state, 'queued');
    await writeJob({ token: 'b'.repeat(64), version: '1.1.0', state: 'failed', message: 'Failed job' }, f.stateDirectory);
    await finishJob(f.stateDirectory);
    assert.equal((await readJob(f.stateDirectory)).message, 'Failed job');
});
