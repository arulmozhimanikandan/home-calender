import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const updateStateDirectory = join(homedir(), '.local', 'state', 'family-calendar');

async function readJson(path) {
    try { return JSON.parse(await readFile(path, 'utf8')); } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}

async function pendingJob(directory = updateStateDirectory) {
    return readJson(join(directory, 'update-request.json'));
}

async function readJob(directory = updateStateDirectory) {
    const request = await pendingJob(directory);
    const status = await readJson(join(directory, 'update-status.json'));
    if (request && request.token !== status?.token) {
        return { token: request.token, version: request.manifest.version, state: 'queued', message: 'Waiting for the update service.' };
    }
    return status;
}

async function queueJob(job, directory = updateStateDirectory) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, `.request-${randomBytes(12).toString('hex')}`);
    try {
        await writeFile(temporary, JSON.stringify(job), { mode: 0o600, flag: 'wx' });
        await link(temporary, join(directory, 'update-request.json'));
    } finally {
        await rm(temporary, { force: true });
    }
}

async function writeJob(status, directory = updateStateDirectory) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, `.status-${randomBytes(12).toString('hex')}`);
    try {
        await writeFile(temporary, JSON.stringify({ ...status, updatedAt: new Date().toISOString() }), { mode: 0o600, flag: 'wx' });
        await rename(temporary, join(directory, 'update-status.json'));
    } finally {
        await rm(temporary, { force: true });
    }
}

async function finishJob(directory = updateStateDirectory) {
    await rm(join(directory, 'update-request.json'));
}

export { updateStateDirectory, pendingJob, readJob, queueJob, writeJob, finishJob };
