import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tar from 'tar';
import { repository, verifyManifest, verifyArchive, isNewer, download, latestRelease } from './release-manifest.mjs';
import { applyUpdate, restoreInstallation, validateArchive, runUpdater } from './update.mjs';
import { signRelease } from './sign-release.mjs';

function signedRelease() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const archive = Buffer.from('release fixture');
    const manifest = {
        format: 1, repository, version: '1.1.0', archive: 'family-calendar-1.1.0.tar.gz',
        bytes: archive.length, sha256: createHash('sha256').update(archive).digest('hex'),
    };
    const bytes = Buffer.from(JSON.stringify(manifest));
    return {
        archive, manifest, bytes, signature: sign(null, bytes, privateKey),
        publicPem: publicKey.export({ type: 'spki', format: 'pem' }), privateKey,
    };
}

async function temporary(t) {
    const directory = await mkdtemp(join(tmpdir(), 'calendar-update-test-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    return directory;
}

test('only signed manifests from the configured repository and matching archives are accepted', () => {
    const f = signedRelease();
    assert.deepEqual(verifyManifest(f.bytes, f.signature, f.publicPem), f.manifest);
    verifyArchive(f.archive, f.manifest);
    assert.throws(() => verifyManifest(Buffer.from('{}'), f.signature, f.publicPem), /signature/);
    assert.throws(() => verifyManifest(f.bytes, f.signature, signedRelease().publicPem), /signature/);
    assert.throws(() => verifyArchive(Buffer.from('different'), f.manifest), /checksum or size/);
    const invalid = Buffer.from(JSON.stringify({ ...f.manifest, repository: 'other/repository' }));
    assert.throws(() => verifyManifest(invalid, sign(null, invalid, f.privateKey), f.publicPem), /Invalid signed/);
});

test('update comparison rejects prereleases, equal versions and downgrades', () => {
    assert.equal(isNewer('1.10.0', '1.9.9'), true);
    assert.equal(isNewer('1.0.0', '1.0.0'), false);
    assert.equal(isNewer('1.0.0', '2.0.0'), false);
    assert.throws(() => isNewer('1.1.0-beta.1', '1.0.0'));
    assert.throws(() => isNewer('01.1.0', '1.0.0'));
});

test('release discovery verifies manifest signatures and never fetches a key from GitHub', async () => {
    const f = signedRelease();
    const urls = [];
    const fetcher = async url => {
        urls.push(url);
        if (url.endsWith('/latest')) return new Response(JSON.stringify({ tag_name: 'v1.1.0', draft: false, prerelease: false }));
        return new Response(url.endsWith('.sig') ? f.signature : f.bytes);
    };
    const result = await latestRelease(f.publicPem, fetcher);
    assert.equal(result.manifest.version, '1.1.0');
    assert.equal(result.archiveUrl, `https://github.com/${repository}/releases/download/v1.1.0/${f.manifest.archive}`);
    assert.equal(urls.length, 3);
    assert.equal(urls.some(url => url.includes('.pem')), false);
    await assert.rejects(latestRelease(f.publicPem, async () => new Response('{}', { status: 404 })), /404/);
});

test('installation refuses releases changed after the signed-in member confirmed them', async t => {
    const directory = await temporary(t);
    const f = signedRelease();
    const originalHome = process.env.HOME;
    process.env.HOME = directory;
    t.after(() => {
        if (originalHome === undefined) delete process.env.HOME;
        else process.env.HOME = originalHome;
    });
    await mkdir(join(directory, '.config', 'family-calendar'), { recursive: true });
    await writeFile(join(directory, '.config', 'family-calendar', 'release-public.pem'), f.publicPem);
    t.mock.method(globalThis, 'fetch', async url => {
        if (url.endsWith('/latest')) return new Response(JSON.stringify({ tag_name: 'v1.1.0', draft: false, prerelease: false }));
        return new Response(url.endsWith('.sig') ? f.signature : f.bytes);
    });
    await assert.rejects(runUpdater('install', true, undefined, {
        expectedManifest: { ...f.manifest, sha256: 'b'.repeat(64) },
    }), /changed after confirmation/);
});

test('release downloads reject unexpected redirect hosts and enforce streaming size limits', async () => {
    let calls = 0;
    await assert.rejects(download('https://github.com/example', 100, async () => {
        calls++;
        return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } });
    }), /Unexpected release/);
    assert.equal(calls, 1);
    await assert.rejects(download('https://github.com/example', 2, async () => new Response('123')), /allowed size/);
    const bytes = await download('https://github.com/example', 3, async url => url.includes('release-assets')
        ? new Response('123')
        : new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/file' } }));
    assert.equal(bytes.toString(), '123');
});

test('publisher signing creates assets that the updater accepts', async t => {
    const directory = await temporary(t);
    const f = signedRelease();
    await mkdir(join(directory, 'release'));
    await writeFile(join(directory, 'package.json'), '{"version":"1.1.0"}');
    await writeFile(join(directory, 'release', f.manifest.archive), f.archive);
    const key = join(directory, 'private.pem');
    await writeFile(key, f.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    await signRelease(directory, key);
    const manifest = verifyManifest(
        await readFile(join(directory, 'release', 'release-manifest.json')),
        await readFile(join(directory, 'release', 'release-manifest.sig')),
        f.publicPem,
    );
    verifyArchive(f.archive, manifest);
    assert.equal((await readdir(join(directory, 'release'))).length, 3);
});

async function installFixture(t) {
    const directory = await temporary(t);
    const root = join(directory, 'calendar');
    const work = join(directory, 'work');
    const staged = join(work, 'staged');
    await mkdir(join(root, 'modules', 'family-calendar-data'), { recursive: true });
    await mkdir(join(staged, 'modules'), { recursive: true });
    await writeFile(join(root, 'package.json'), '{"version":"1.0.0"}');
    await writeFile(join(staged, 'package.json'), '{"version":"1.1.0"}');
    await writeFile(join(root, '.env'), 'PRIVATE_FIXTURE=value');
    await writeFile(join(root, 'modules/family-calendar-data/calendar.sqlite'), 'original database');
    await writeFile(join(root, 'modules/family-calendar-data/calendar.key'), 'fixture key');
    return { root, work, staged, backup: join(work, 'previous-installation'), version: '1.1.0', previousVersion: '1.0.0' };
}

test('update stops service before copying private data, switches installation, and retains backup', async t => {
    const plan = await installFixture(t);
    const calls = [];
    await applyUpdate(plan, {
        service: async verb => {
            calls.push(verb);
            if (verb === 'stop') await assert.rejects(stat(join(plan.staged, '.env')), { code: 'ENOENT' });
        },
        health: async version => {
            calls.push(version);
            assert.equal(JSON.parse(await readFile(join(plan.root, 'package.json'))).version, '1.1.0');
            assert.equal(await readFile(join(plan.root, 'modules/family-calendar-data/calendar.sqlite'), 'utf8'), 'original database');
            await stat(join(plan.root, '.calendar-maintenance'));
        },
    });
    assert.deepEqual(calls, ['stop', 'start', '1.1.0']);
    assert.equal(await readFile(join(plan.root, '.env'), 'utf8'), 'PRIVATE_FIXTURE=value');
    assert.equal(await readFile(join(plan.backup, 'modules/family-calendar-data/calendar.key'), 'utf8'), 'fixture key');
    assert.equal((await stat(join(plan.root, '.env'))).mode & 0o777, 0o600);
    await assert.rejects(stat(join(plan.root, '.calendar-maintenance')), { code: 'ENOENT' });
});

test('failed health check restores the original database even if the new version migrated its copy', async t => {
    const plan = await installFixture(t);
    const calls = [];
    await assert.rejects(applyUpdate(plan, {
        service: async verb => { calls.push(verb); },
        health: async version => {
            calls.push(version);
            if (version === '1.1.0') {
                await writeFile(join(plan.root, 'modules/family-calendar-data/calendar.sqlite'), 'migrated database');
                throw new Error('Unhealthy new version');
            }
        },
    }), /previous installation and data were restored/);
    assert.deepEqual(calls, ['stop', 'start', '1.1.0', 'stop', 'start', '1.0.0']);
    assert.equal(JSON.parse(await readFile(join(plan.root, 'package.json'))).version, '1.0.0');
    assert.equal(await readFile(join(plan.root, 'modules/family-calendar-data/calendar.sqlite'), 'utf8'), 'original database');
    assert.equal(await readFile(join(plan.work, 'failed-installation/modules/family-calendar-data/calendar.sqlite'), 'utf8'), 'migrated database');
});

test('interrupted directory switch can restore the old installation while the app directory is missing', async t => {
    const plan = await installFixture(t);
    await rename(plan.root, plan.backup);
    const calls = [];
    await restoreInstallation(plan, {
        service: async verb => { calls.push(verb); },
        health: async version => { calls.push(version); },
    });
    assert.deepEqual(calls, ['stop', 'start', '1.0.0']);
    assert.equal(await readFile(join(plan.root, '.env'), 'utf8'), 'PRIVATE_FIXTURE=value');
});

test('linked private data refuses installation and a failed recovery is surfaced explicitly', async t => {
    const plan = await installFixture(t);
    await symlink(join(plan.root, '.env'), join(plan.root, 'modules/family-calendar-data/link'));
    await assert.rejects(applyUpdate(plan, {
        service: async () => {},
        health: async () => {},
    }), /linked or special data/);
    const second = await installFixture(t);
    await assert.rejects(applyUpdate(second, {
        service: async () => { throw new Error('System service failure'); },
        health: async () => {},
    }), error => error instanceof AggregateError && error.errors.length === 2);
});

test('archive validation rejects links, duplicates, and bundled user data before extraction', async t => {
    const directory = await temporary(t);
    const name = 'family-calendar-1.1.0';
    const files = ['package.json', 'package-lock.json', 'server.mjs', 'dist/index.html', 'dist/index.mjs', 'dist/style.css', 'scripts/update.mjs'];
    for (const file of files) {
        await mkdir(join(directory, name, file, '..'), { recursive: true });
        await writeFile(join(directory, name, file), 'fixture');
    }
    const archive = join(directory, 'release.tar.gz');
    await tar.c({ cwd: directory, file: archive, gzip: true }, [name]);
    await validateArchive(archive, '1.1.0');
    await symlink('package.json', join(directory, name, 'link'));
    await tar.c({ cwd: directory, file: archive, gzip: true }, [name]);
    await assert.rejects(validateArchive(archive, '1.1.0'), /unsafe path/);
    await rm(join(directory, name, 'link'));
    await writeFile(join(directory, name, '.env'), 'private fixture');
    await tar.c({ cwd: directory, file: archive, gzip: true }, [name]);
    await assert.rejects(validateArchive(archive, '1.1.0'), /unsafe path/);
    await rm(join(directory, name, '.env'));
    await tar.c({ cwd: directory, file: archive, gzip: true }, [name, `${name}/server.mjs`]);
    await assert.rejects(validateArchive(archive, '1.1.0'), /duplicate/);
});
