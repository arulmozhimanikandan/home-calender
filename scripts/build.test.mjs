import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildApp } from './build.mjs';
import { packageApp } from './package.mjs';
import { validateArchive } from './update.mjs';

async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), 'calendar-build-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const files = {
        'index.html': '<link rel="stylesheet" href="style.css"><script type="module">import { starter } from "./index.mjs"; starter();</script>',
        'index.mjs': 'import { releaseGreeting } from "./modules/greeting.mjs";\n\nexport function starter() {\n    document.title = releaseGreeting;\n}\n',
        'style.css': '\nbody {\n    background-color: #e6eeea;\n    color: #1e3a36;\n    padding: 24px;\n}\n',
        'modules/greeting.mjs': 'export const releaseGreeting = "Calendar build fixture";\n',
        'server.mjs': 'export { releaseStatus } from "./modules/db/runtime.mjs";\n',
        'modules/db/runtime.mjs': 'export function releaseStatus() { return "runtime-ready"; }\n',
        'modules/db/unused-private.mjs': 'not part of the runtime graph',
        'modules/family-calendar-data/calendar.sqlite': 'private fixture data',
        'modules/family-calendar-data/calendar.key': 'private fixture key',
        '.env': 'PRIVATE_FIXTURE_SETTING=not-for-release',
        'README.md': 'Build fixture documentation.',
    };
    for (const [file, content] of Object.entries(files)) {
        await mkdir(join(root, file, '..'), { recursive: true });
        await writeFile(join(root, file), content);
    }
    await mkdir(join(root, 'scripts'));
    for (const file of ['build.mjs', 'package.mjs', 'install-raspberry-pi.sh', 'start-kiosk.sh', 'update.mjs', 'release-manifest.mjs', 'sign-release.mjs', 'update-worker.mjs', 'update-job.mjs', 'supervise-kiosk.sh', 'set-kiosk-pin.sh', 'set-kiosk-pin.mjs', 'enable-kiosk-supervision.sh', 'setup-boot-splash.sh', 'quiet-boot.mjs']) {
        await copyFile(new URL(file, import.meta.url), join(root, 'scripts', file));
    }
    await mkdir(join(root, 'assets', 'plymouth'), { recursive: true });
    for (const file of ['family-calendar.plymouth', 'family-calendar.script']) {
        await copyFile(new URL(`../assets/plymouth/${file}`, import.meta.url), join(root, 'assets', 'plymouth', file));
    }
    await copyFile(new URL('../package.json', import.meta.url), join(root, 'package.json'));
    await copyFile(new URL('../package-lock.json', import.meta.url), join(root, 'package-lock.json'));
    return root;
}

test('browser build bundles dependencies and reduces JavaScript/CSS while retaining HTML entry points', async t => {
    const root = await fixture(t);
    const metadata = await buildApp(root);
    const javascript = await readFile(join(root, 'dist/index.mjs'), 'utf8');
    const css = await readFile(join(root, 'dist/style.css'), 'utf8');
    const sourceJsSize = (await Promise.all(Object.keys(metadata.inputs)
        .filter(file => file.endsWith('.mjs')).map(file => readFile(join(root, file)))))
        .reduce((size, file) => size + file.length, 0);
    assert.ok(Buffer.byteLength(javascript) < sourceJsSize);
    assert.ok(Buffer.byteLength(css) < (await readFile(join(root, 'style.css'))).length);
    assert.doesNotMatch(javascript, /from\s*["']\.\/modules/);
    assert.match(javascript, /starter/);
    assert.equal(await readFile(join(root, 'dist/index.html'), 'utf8'), await readFile(join(root, 'index.html'), 'utf8'));
    assert.equal((await readdir(join(root, 'dist'))).some(file => file.endsWith('.map')), false);
});

test('failed compilation keeps the previous build and removes temporary output', async t => {
    const root = await fixture(t);
    await buildApp(root);
    const previous = await readFile(join(root, 'dist/index.mjs'), 'utf8');
    await writeFile(join(root, 'index.mjs'), 'export function {');
    await assert.rejects(buildApp(root));
    assert.equal(await readFile(join(root, 'dist/index.mjs'), 'utf8'), previous);
    assert.equal((await readdir(root)).some(file => file.startsWith('.calendar-build-')), false);
});

test('release archive contains a working module graph and built assets, but no private or unrelated files', async t => {
    const root = await fixture(t);
    const archive = await packageApp(root);
    await validateArchive(archive, JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version);
    const entries = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' });
    assert.match(entries, /\/dist\/index.mjs/);
    assert.match(entries, /\/scripts\/install-raspberry-pi.sh/);
    assert.match(entries, /\/modules\/db\/runtime.mjs/);
    assert.doesNotMatch(entries, /\.env|calendar\.sqlite|calendar\.key|unused-private|node_modules|\.test\.mjs/);
    const unpacked = join(root, 'unpacked');
    await mkdir(unpacked);
    execFileSync('tar', ['-xzf', archive, '-C', unpacked]);
    const [directory] = await readdir(unpacked);
    const app = join(unpacked, directory);
    const url = pathToFileURL(join(app, 'server.mjs')).href;
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', `const app = await import(${JSON.stringify(url)}); console.log(app.releaseStatus());`], { encoding: 'utf8' });
    assert.equal(output.trim(), 'runtime-ready');
    assert.equal(await readFile(join(app, 'dist/index.mjs'), 'utf8'), await readFile(join(root, 'dist/index.mjs'), 'utf8'));
    assert.equal(JSON.parse(await readFile(join(app, 'package.json'), 'utf8')).scripts.test, undefined);
});
