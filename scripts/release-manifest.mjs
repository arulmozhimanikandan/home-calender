import { createHash, createPublicKey, verify } from 'node:crypto';

const repository = 'arulmozhimanikandan/home-calender';
const maxArchiveBytes = 50 * 1024 * 1024;

function versionParts(version) {
    if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
        throw new Error('Updates require a stable major.minor.patch version.');
    }
    const parts = version.split('.').map(Number);
    if (!parts.every(Number.isSafeInteger)) throw new Error('Invalid release version.');
    return parts;
}

function isNewer(candidate, current) {
    const a = versionParts(candidate);
    const b = versionParts(current);
    for (let index = 0; index < 3; index++) {
        if (a[index] !== b[index]) return a[index] > b[index];
    }
    return false;
}

function verifyManifest(bytes, signature, publicPem) {
    const key = createPublicKey(publicPem);
    if (key.asymmetricKeyType !== 'ed25519' || signature.length !== 64 || !verify(null, bytes, key, signature)) {
        throw new Error('Release signature verification failed. Nothing was installed.');
    }
    const manifest = JSON.parse(bytes.toString('utf8'));
    versionParts(manifest.version);
    if (manifest.repository !== repository || manifest.format !== 1 ||
        manifest.archive !== `family-calendar-${manifest.version}.tar.gz` ||
        !/^[a-f0-9]{64}$/.test(manifest.sha256) ||
        !Number.isSafeInteger(manifest.bytes) || manifest.bytes < 1 || manifest.bytes > maxArchiveBytes) {
        throw new Error('Invalid signed release manifest.');
    }
    return manifest;
}

function verifyArchive(bytes, manifest) {
    if (bytes.length !== manifest.bytes || createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) {
        throw new Error('Release archive checksum or size does not match the signed manifest.');
    }
}

async function download(url, limit, fetcher = fetch) {
    const hosts = new Set(['api.github.com', 'github.com', 'release-assets.githubusercontent.com']);
    for (let redirect = 0; redirect <= 5; redirect++) {
        const target = new URL(url);
        if (target.protocol !== 'https:' || !hosts.has(target.hostname) || target.username || target.password || target.port) {
            throw new Error('Unexpected release download address.');
        }
        const response = await fetcher(target.href, {
            redirect: 'manual', signal: AbortSignal.timeout(60000),
            headers: {
                'User-Agent': 'home-calendar-updater',
                Accept: target.hostname === 'api.github.com' ? 'application/vnd.github+json' : 'application/octet-stream',
            },
        });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers.get('location');
            await response.body?.cancel();
            if (!location) throw new Error('Release redirect is missing a destination.');
            url = new URL(location, target).href;
            continue;
        }
        if (!response.ok || !response.body) {
            await response.body?.cancel();
            throw new Error(`Release download failed (${response.status}). Check internet access and published releases.`);
        }
        const chunks = [];
        let length = 0;
        for await (const chunk of response.body) {
            length += chunk.length;
            if (length > limit) throw new Error('Release download exceeds its allowed size.');
            chunks.push(Buffer.from(chunk));
        }
        return Buffer.concat(chunks);
    }
    throw new Error('Too many release download redirects.');
}

async function latestRelease(publicPem, fetcher = fetch) {
    const release = JSON.parse((await download(`https://api.github.com/repos/${repository}/releases/latest`, 1024 * 1024, fetcher)).toString('utf8'));
    if (release.draft !== false || release.prerelease !== false || typeof release.tag_name !== 'string') {
        throw new Error('Expected a published stable GitHub release.');
    }
    const version = release.tag_name.replace(/^v/, '');
    versionParts(version);
    const base = `https://github.com/${repository}/releases/download/${encodeURIComponent(release.tag_name)}/`;
    const [bytes, signature] = await Promise.all([
        download(`${base}release-manifest.json`, 8192, fetcher),
        download(`${base}release-manifest.sig`, 64, fetcher),
    ]);
    const manifest = verifyManifest(bytes, signature, publicPem);
    if (manifest.version !== version) throw new Error('Release tag does not match its signed manifest.');
    return { manifest, archiveUrl: `${base}${manifest.archive}` };
}

export { repository, maxArchiveBytes, versionParts, isNewer, verifyManifest, verifyArchive, download, latestRelease };
