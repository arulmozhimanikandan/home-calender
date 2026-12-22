import { randomBytes, createPublicKey } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isNewer, latestRelease } from '../../../scripts/release-manifest.mjs';
import { pendingJob, readJob, queueJob, updateStateDirectory } from '../../../scripts/update-job.mjs';

class UpdateError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

function publicJob(job) {
    return job ? { state: job.state, version: job.version, message: job.message } : null;
}

function createUpdateManager({
    appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..'),
    stateDirectory = updateStateDirectory,
    publicKeyPath = join(homedir(), '.config', 'family-calendar', 'release-public.pem'),
    canInstall = () => process.platform === 'linux' && process.getuid?.() === 1000 && process.env.FAMILY_CALENDAR_WEB_UPDATES === '1',
    findRelease = latestRelease,
} = {}) {
    const confirmations = new Map();
    let checking = false;

    async function configuration() {
        let publicKey;
        try {
            publicKey = await readFile(publicKeyPath);
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            return { configured: false, publicKey: null };
        }
        if (createPublicKey(publicKey).asymmetricKeyType !== 'ed25519') {
            throw new UpdateError('The installed release public key must be Ed25519.');
        }
        return { configured: true, publicKey };
    }

    async function status() {
        const { version } = JSON.parse(await readFile(join(appRoot, 'package.json'), 'utf8'));
        const { configured } = await configuration();
        return {
            current_version: version, configured, installation_enabled: configured && canInstall(),
            pending: Boolean(await pendingJob(stateDirectory)),
            job: publicJob(await readJob(stateDirectory)),
        };
    }

    async function check(profileId) {
        if (checking) throw new UpdateError('An update check is already running.', 409);
        checking = true;
        try {
            if (await pendingJob(stateDirectory)) throw new UpdateError('An update is already queued or running.', 409);
            const { configured, publicKey } = await configuration();
            if (!configured) throw new UpdateError('Install the trusted release public key on the Pi before checking for updates.', 503);
            const release = await findRelease(publicKey);
            const { version } = JSON.parse(await readFile(join(appRoot, 'package.json'), 'utf8'));
            for (const [token, item] of confirmations) {
                if (item.expires <= Date.now() || item.profileId === profileId) confirmations.delete(token);
            }
            const available = isNewer(release.manifest.version, version);
            const confirmation = available && canInstall() ? randomBytes(32).toString('hex') : null;
            if (confirmation) confirmations.set(confirmation, { profileId, manifest: release.manifest, expires: Date.now() + 10 * 60000 });
            return {
                current_version: version, available, version: release.manifest.version,
                confirmation, installation_enabled: canInstall(),
            };
        } finally {
            checking = false;
        }
    }

    async function install(profileId, confirmation) {
        if (!canInstall()) throw new UpdateError('Run the updated Raspberry Pi installer to enable in-app installation.', 503);
        const item = typeof confirmation === 'string' ? confirmations.get(confirmation) : null;
        if (!item || item.profileId !== profileId || item.expires <= Date.now()) {
            throw new UpdateError('Update confirmation expired or belongs to another profile. Check again.', 409);
        }
        confirmations.delete(confirmation);
        try {
            await queueJob({ token: confirmation, manifest: item.manifest }, stateDirectory);
        } catch (error) {
            if (error.code === 'EEXIST') throw new UpdateError('An update is already queued or running.', 409);
            throw error;
        }
        return { token: confirmation, version: item.manifest.version };
    }

    async function progress(token) {
        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new UpdateError('Update job not found.', 404);
        const job = await readJob(stateDirectory);
        if (!job || job.token !== token) throw new UpdateError('Update job not found.', 404);
        return publicJob(job);
    }

    return { status, check, install, progress };
}

const updateManager = createUpdateManager();
export { UpdateError, createUpdateManager, updateManager };
