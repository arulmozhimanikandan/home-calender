import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runUpdater } from './update.mjs';
import { pendingJob, writeJob, finishJob, updateStateDirectory } from './update-job.mjs';

async function runWorker({ directory = updateStateDirectory, updater = runUpdater } = {}) {
    const job = await pendingJob(directory);
    if (!job) return;
    if (!/^[a-f0-9]{64}$/.test(job.token) || !job.manifest || typeof job.manifest.version !== 'string') {
        throw new Error('Invalid update request. Inspect the private update state directory.');
    }
    const report = (state, message) => writeJob({ token: job.token, version: job.manifest.version, state, message }, directory);
    try {
        await report('checking', 'Verifying the confirmed release again.');
        const result = await updater('install', true, undefined, {
            serviceMode: true, expectedManifest: job.manifest,
            report,
        });
        if (result.version !== job.manifest.version) throw new Error('The installed version does not match the confirmed update.');
        await report('complete', `Version ${result.version} is ready. Reload the calendar and sign in again.`);
    } catch (error) {
        console.error('Calendar update worker failed:', error);
        await report('failed', error instanceof AggregateError
            ? 'Update recovery needs attention. Ask the device maintainer to inspect the update service logs.'
            : 'Update did not complete. Check the update service logs before retrying; reload to reconnect to the calendar.');
        throw error;
    } finally {
        await finishJob(directory);
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try { await runWorker(); } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

export { runWorker };
