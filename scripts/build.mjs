import { build } from 'esbuild';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function buildApp(root = projectRoot) {
    const staging = await mkdtemp(join(root, '.calendar-build-'));
    try {
        const result = await build({
            absWorkingDir: root,
            entryPoints: ['index.mjs', 'style.css'],
            outdir: staging,
            outExtension: { '.js': '.mjs' },
            bundle: true,
            format: 'esm',
            platform: 'browser',
            target: 'es2022',
            minify: true,
            metafile: true,
            legalComments: 'eof',
        });
        await writeFile(join(staging, 'index.html'), await readFile(join(root, 'index.html')));
        const destination = join(root, 'dist');
        await mkdir(destination, { recursive: true });
        for (const file of ['index.mjs', 'style.css', 'index.html']) {
            await rename(join(staging, file), join(destination, file));
        }
        return result.metafile;
    } finally {
        await rm(staging, { recursive: true, force: true });
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await buildApp();
    console.log('Built minified browser assets in dist/. Restart the server to use them.');
}

export { buildApp };
