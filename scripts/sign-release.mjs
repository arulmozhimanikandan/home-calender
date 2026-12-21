import { createHash, createPrivateKey, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { repository, maxArchiveBytes, versionParts } from './release-manifest.mjs';

async function signRelease(root, keyPath) {
    const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    versionParts(version);
    const archive = `family-calendar-${version}.tar.gz`;
    const bytes = await readFile(join(root, 'release', archive));
    if (bytes.length > maxArchiveBytes) throw new Error('Release archive is too large.');
    const key = createPrivateKey(await readFile(keyPath));
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Use an Ed25519 release signing key.');
    const manifest = Buffer.from(`${JSON.stringify({
        format: 1, repository, version, archive, bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
    }, null, 2)}\n`);
    await writeFile(join(root, 'release', 'release-manifest.json'), manifest);
    await writeFile(join(root, 'release', 'release-manifest.sig'), sign(null, manifest, key));
    console.log(`Signed ${archive}. Publish the archive, release-manifest.json and release-manifest.sig together.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    if (process.argv.length !== 3) throw new Error('Usage: npm run release:sign -- /private/path/release-private.pem');
    await signRelease(resolve(dirname(fileURLToPath(import.meta.url)), '..'), resolve(process.argv[2]));
}

export { signRelease };
