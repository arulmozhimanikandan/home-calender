import { spawnSync } from 'node:child_process';
import { cp, chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as tar from 'tar';
import { download, isNewer, latestRelease, verifyArchive } from './release-manifest.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const serviceName = 'family-calendar.service';
const marker = '.calendar-maintenance';

async function exists(path) {
    try { await lstat(path); return true; } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
    }
}

function command(program, args, cwd, capture = false) {
    const result = spawnSync(program, args, {
        cwd, stdio: capture ? 'pipe' : 'inherit', encoding: 'utf8',
        timeout: 15 * 60 * 1000,
        env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${program} ${args.join(' ')} failed${capture ? `: ${result.stderr}` : '.'}`);
    return result.stdout?.trim();
}

async function health(version) {
    let failure;
    for (let attempt = 0; attempt < 30; attempt++) {
        try {
            const response = await fetch('http://127.0.0.1:3000/health', { signal: AbortSignal.timeout(2000), cache: 'no-store' });
            if (!response.ok || (await response.json()).version !== version) throw new Error('Unexpected calendar health response.');
            return;
        } catch (error) {
            failure = error;
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
    }
    throw new Error(`Calendar did not become healthy: ${failure.message}`);
}

async function validateArchive(file, version) {
    const prefix = `family-calendar-${version}`;
    const names = new Set();
    let size = 0;
    let invalid;
    await tar.t({
        file, strict: true,
        onReadEntry(entry) {
            const name = entry.path.replace(/\/$/, '');
            const segments = name.split('/');
            size += entry.size;
            if (!['File', 'Directory'].includes(entry.type) || segments[0] !== prefix ||
                segments.some(part => !part || part === '.' || part === '..' || part.startsWith('.')) ||
                name.includes('\\') || segments.includes('node_modules') || segments.includes('family-calendar-data') ||
                names.has(name) || names.size >= 1000 || size > 200 * 1024 * 1024) {
                invalid = 'Release archive contains an unsafe path, link, duplicate, private data, or excessive content.';
            }
            names.add(name);
        },
    });
    if (invalid) throw new Error(invalid);
    for (const required of ['package.json', 'package-lock.json', 'server.mjs', 'dist/index.html', 'dist/index.mjs', 'dist/style.css', 'scripts/update.mjs']) {
        if (!names.has(`${prefix}/${required}`)) throw new Error(`Release is missing ${required}.`);
    }
}

async function privateCopy(source, destination) {
    const info = await lstat(source);
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) {
        throw new Error(`Refusing to copy linked or special data: ${source}`);
    }
    if (info.isDirectory()) {
        await mkdir(destination, { mode: 0o700 });
        for (const name of await readdir(source)) await privateCopy(join(source, name), join(destination, name));
    } else {
        await cp(source, destination, { errorOnExist: true, force: false });
        await chmod(destination, 0o600);
    }
}

async function restoreInstallation(plan, operations) {
    await operations.service('stop');
    if (await exists(plan.backup)) {
        if (await exists(plan.root)) await rename(plan.root, join(plan.work, 'failed-installation'));
        await rename(plan.backup, plan.root);
    }
    await rm(join(plan.root, marker), { force: true });
    await operations.service('start');
    await operations.health(plan.previousVersion);
}

async function applyUpdate(plan, operations) {
    await writeFile(join(plan.root, marker), 'Calendar update in progress.\n', { mode: 0o600, flag: 'wx' });
    try {
        await operations.service('stop');
        const data = join('modules', 'family-calendar-data');
        if (await exists(join(plan.root, data))) {
            await mkdir(join(plan.staged, 'modules'), { recursive: true });
            await privateCopy(join(plan.root, data), join(plan.staged, data));
        }
        if (await exists(join(plan.root, '.env'))) await privateCopy(join(plan.root, '.env'), join(plan.staged, '.env'));
        await writeFile(join(plan.staged, marker), 'Calendar update validation in progress.\n', { mode: 0o600, flag: 'wx' });
        await chmod(plan.root, 0o700);
        await rename(plan.root, plan.backup);
        await rename(plan.staged, plan.root);
        await operations.service('start');
        await operations.report?.('validating', 'Checking the new server; access stays in maintenance until validation completes.');
        await operations.health(plan.version);
        await operations.commit?.();
        await rm(join(plan.root, marker));
    } catch (error) {
        try {
            await restoreInstallation(plan, operations);
        } catch (rollbackError) {
            throw new AggregateError([error, rollbackError], 'Update and recovery failed. Keep the update lock and run the recover command.');
        }
        throw new Error(`Update failed; the previous installation and data were restored: ${error.message}`);
    }
}

async function writePlan(lock, plan) {
    await writeFile(join(lock, 'state.json.tmp'), `${JSON.stringify(plan)}\n`, { mode: 0o600 });
    await rename(join(lock, 'state.json.tmp'), join(lock, 'state.json'));
}

async function maintenancePreflight(appRoot, recovering = false, serviceMode = false) {
    if (process.platform !== 'linux' || process.getuid?.() !== 1000) {
        throw new Error('Install/recover on the Pi as its primary user (UID 1000), not with sudo.');
    }
    const ownerPath = recovering && !(await exists(appRoot)) ? dirname(appRoot) : appRoot;
    if (await realpath(ownerPath) !== ownerPath || (await stat(ownerPath)).uid !== process.getuid()) {
        throw new Error('The application must be a real directory owned by the current user.');
    }
    if (!relative(appRoot, process.execPath).startsWith('..')) {
        throw new Error('Use a Node.js runtime outside the application directory.');
    }
    const workingDirectory = command('systemctl', ['show', serviceName, '--property=WorkingDirectory', '--value'], dirname(appRoot), true);
    if (workingDirectory !== appRoot) throw new Error('The installed calendar service points to a different directory. Rerun the Pi installer.');
    if (!serviceMode) command('sudo', ['-v'], appRoot);
}

async function runUpdater(action, confirmed, appRoot = root, { serviceMode = false, expectedManifest, report } = {}) {
    if (serviceMode && process.env.FAMILY_CALENDAR_UPDATE_SERVICE !== '1') {
        throw new Error('Non-interactive updates must run through the dedicated update service.');
    }
    if (!['check', 'install', 'recover'].includes(action) || (action !== 'check' && !confirmed)) {
        throw new Error('Usage: npm run update:check | npm run update:install -- --yes | node scripts/update.mjs recover --yes');
    }
    const lock = join(dirname(appRoot), `.${basename(appRoot)}-update-lock`);
    const operations = {
        service: async verb => {
            if (serviceMode) command('systemctl', ['--no-ask-password', verb, serviceName], dirname(appRoot));
            else command('sudo', ['systemctl', verb, serviceName], dirname(appRoot));
        },
        health,
        report,
    };
    if (action === 'recover') {
        await maintenancePreflight(appRoot, true);
        const plan = JSON.parse(await readFile(join(lock, 'state.json'), 'utf8'));
        if (plan.root !== appRoot || dirname(plan.work) !== dirname(appRoot) ||
            !basename(plan.work).startsWith(`.${basename(appRoot)}-update-`) ||
            plan.backup !== join(plan.work, 'previous-installation')) {
            throw new Error('Invalid recovery paths. Inspect the update lock manually.');
        }
        try {
            process.kill(plan.pid, 0);
            throw new Error('The update process may still be running; do not recover concurrently.');
        } catch (error) {
            if (error.code !== 'ESRCH') throw error;
        }
        if (plan.committed) {
            await operations.service('start');
            await operations.health(plan.version);
            await rm(join(appRoot, marker), { force: true });
        } else {
            await restoreInstallation(plan, operations);
        }
        await rm(lock, { recursive: true });
        console.log('Recovery completed. Retained recovery files:', plan.work);
        return;
    }
    let current = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    const publicKeyPath = join(homedir(), '.config', 'family-calendar', 'release-public.pem');
    const publicKey = await readFile(publicKeyPath).catch(error => {
        throw new Error(`Cannot load trusted release public key at ${publicKeyPath}: ${error.message}`);
    });
    const release = await latestRelease(publicKey);
    if (expectedManifest && ['version', 'sha256', 'bytes', 'archive', 'repository'].some(key => release.manifest[key] !== expectedManifest[key])) {
        throw new Error('The published release changed after confirmation. Check for updates again.');
    }
    if (!isNewer(release.manifest.version, current.version)) {
        console.log(`Installed ${current.version}; no newer signed stable release.`);
        return { version: current.version };
    }
    console.log(`Signed update available: ${current.version} -> ${release.manifest.version}`);
    if (action === 'check') return;
    await maintenancePreflight(root, false, serviceMode);
    await mkdir(lock, { mode: 0o700 }).catch(error => {
        throw new Error(`Cannot lock updates (${error.code}). Another update may be running; use recovery after an interrupted update.`);
    });
    let work;
    let keepRecovery = false;
    try {
        current = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
        if (!isNewer(release.manifest.version, current.version)) throw new Error('The installed version changed while checking; rerun the update check.');
        work = await mkdtemp(join(dirname(root), `.${basename(root)}-update-`));
        const plan = {
            root, work, backup: join(work, 'previous-installation'),
            staged: join(work, `family-calendar-${release.manifest.version}`),
            version: release.manifest.version, previousVersion: current.version, pid: process.pid,
        };
        await writePlan(lock, plan);
        operations.commit = async () => {
            plan.committed = true;
            await writePlan(lock, plan);
        };
        const archive = join(work, release.manifest.archive);
        await report?.('downloading', 'Downloading the signed calendar update. The calendar is still available.');
        const bytes = await download(release.archiveUrl, release.manifest.bytes);
        verifyArchive(bytes, release.manifest);
        await writeFile(archive, bytes, { mode: 0o600 });
        await validateArchive(archive, plan.version);
        await tar.x({ file: archive, cwd: work, strict: true, noChmod: true });
        const stagedManifest = JSON.parse(await readFile(join(plan.staged, 'package.json'), 'utf8'));
        if (stagedManifest.version !== plan.version) throw new Error('Archive package version does not match the signed release.');
        await report?.('preparing', 'Preparing dependencies. The calendar is still available.');
        command('npm', ['ci', '--omit=dev', '--ignore-scripts', '--engine-strict'], plan.staged);
        command(process.execPath, ['--check', 'server.mjs'], plan.staged);
        console.log(`Installing. Recovery directory: ${work}`);
        process.chdir(dirname(root));
        await report?.('installing', 'Installing the update. The calendar may disconnect briefly; do not turn off the Pi.');
        try {
            await applyUpdate(plan, operations);
        } catch (error) {
            keepRecovery = error instanceof AggregateError;
            throw error;
        }
        console.log(`Installed ${plan.version}. Previous installation retained at ${plan.backup}. Reload the kiosk browser.`);
        return { version: plan.version };
    } finally {
        if (!keepRecovery) {
            await rm(lock, { recursive: true });
            if (work && !(await exists(join(work, 'previous-installation'))) && !(await exists(join(work, 'failed-installation')))) {
                await rm(work, { recursive: true });
            }
        }
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const args = process.argv.slice(3);
        let recoveryRoot = root;
        if (args.includes('--app-dir')) {
            const index = args.indexOf('--app-dir');
            if (process.argv[2] !== 'recover' || !args[index + 1]) throw new Error('--app-dir is only for recovery.');
            recoveryRoot = resolve(args[index + 1]);
            args.splice(index, 2);
        }
        if (args.some(arg => arg !== '--yes')) throw new Error('Unknown updater option.');
        await runUpdater(process.argv[2], args.includes('--yes'), recoveryRoot);
    } catch (error) {
        console.error(error.message);
        if (error instanceof AggregateError) for (const cause of error.errors) console.error(cause.message);
        process.exitCode = 1;
    }
}

export { applyUpdate, restoreInstallation, validateArchive, runUpdater };
