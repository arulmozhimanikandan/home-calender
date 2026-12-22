import { build } from 'esbuild';
import * as tar from 'tar';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './build.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function packageApp(root = projectRoot) {
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
        throw new Error('Set a valid package version before creating a release.');
    }
    const frontend = await buildApp(root);
    const backend = await build({
        absWorkingDir: root,
        entryPoints: ['server.mjs'],
        bundle: true,
        platform: 'node',
        format: 'esm',
        packages: 'external',
        write: false,
        metafile: true,
        target: 'node22',
    });
    const files = new Set([
        ...Object.keys(frontend.inputs), ...Object.keys(backend.metafile.inputs),
        'index.html', 'README.md', 'package-lock.json',
        'scripts/build.mjs', 'scripts/package.mjs',
        'scripts/update.mjs', 'scripts/release-manifest.mjs', 'scripts/sign-release.mjs',
        'scripts/update-worker.mjs', 'scripts/update-job.mjs',
        'scripts/supervise-kiosk.sh', 'scripts/set-kiosk-pin.sh', 'scripts/set-kiosk-pin.mjs', 'scripts/enable-kiosk-supervision.sh',
        'scripts/setup-boot-splash.sh', 'scripts/quiet-boot.mjs',
        'assets/plymouth/family-calendar.plymouth', 'assets/plymouth/family-calendar.script',
        'scripts/install-raspberry-pi.sh', 'scripts/start-kiosk.sh',
        'dist/index.html', 'dist/index.mjs', 'dist/style.css',
    ]);
    const staging = await mkdtemp(join(tmpdir(), 'family-calendar-release-'));
    try {
        const name = `family-calendar-${manifest.version}`;
        const directory = join(staging, name);
        await mkdir(directory);
        for (const file of files) {
            const source = resolve(root, file);
            const path = relative(root, source);
            if (path.startsWith('..') || path.split(/[\\/]/).includes('node_modules')) {
                throw new Error(`Cannot include a dependency outside the application: ${file}`);
            }
            const destination = join(directory, path);
            await mkdir(dirname(destination), { recursive: true });
            await copyFile(source, destination);
        }
        const runtimeManifest = structuredClone(manifest);
        delete runtimeManifest.scripts.test;
        await writeFile(join(directory, 'package.json'), `${JSON.stringify(runtimeManifest, null, 2)}\n`);
        const archive = `${name}.tar.gz`;
        await tar.c({ file: join(staging, archive), cwd: staging, gzip: true, portable: true }, [name]);
        const destination = join(root, 'release');
        await mkdir(destination, { recursive: true });
        await rename(join(staging, archive), join(destination, archive));
        return join(destination, archive);
    } finally {
        await rm(staging, { recursive: true, force: true });
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    console.log(`Created ${await packageApp()}`);
}

export { packageApp };
