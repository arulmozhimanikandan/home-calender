import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

class KioskError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

function createKioskManager({
    pinFile = join(homedir(), '.config', 'family-calendar', 'kiosk-owner.json'),
    stateDirectory = join(homedir(), '.local', 'state', 'family-calendar'),
    now = Date.now,
    isRunning = pid => {
        try { process.kill(pid, 0); return true; } catch (error) {
            if (error.code === 'ESRCH') return false;
            throw error;
        }
    },
} = {}) {
    let failures = 0;
    let lockedUntil = 0;

    function setPin(pin) {
        if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) throw new KioskError('Choose a six-digit owner PIN.');
        const salt = randomBytes(16).toString('hex');
        const hash = scryptSync(pin, salt, 64).toString('hex');
        mkdirSync(dirname(pinFile), { recursive: true, mode: 0o700 });
        writeFileSync(pinFile, JSON.stringify({ salt, hash }), { mode: 0o600, flag: 'wx' });
    }

    function requestMaintenance(pin) {
        if (now() < lockedUntil) throw new KioskError('Too many incorrect PINs. Try again in 15 minutes.', 429);
        let record;
        try { record = JSON.parse(readFileSync(pinFile, 'utf8')); } catch (error) {
            if (error.code === 'ENOENT') throw new KioskError('The owner PIN has not been configured on this Pi.', 503);
            throw error;
        }
        if (!/^[a-f0-9]{32}$/.test(record.salt) || !/^[a-f0-9]{128}$/.test(record.hash)) {
            throw new KioskError('The owner PIN configuration is invalid. Ask the device maintainer to repair it.', 503);
        }
        const valid = typeof pin === 'string' && /^\d{6}$/.test(pin) &&
            timingSafeEqual(scryptSync(pin, record.salt, 64), Buffer.from(record.hash, 'hex'));
        if (!valid) {
            failures++;
            if (failures >= 5) { lockedUntil = now() + 15 * 60000; failures = 0; }
            throw new KioskError('Incorrect owner PIN.', 401);
        }
        failures = 0;
        let pid;
        try { pid = Number(readFileSync(join(stateDirectory, 'kiosk-supervisor.pid'), 'utf8')); } catch (error) {
            if (error.code === 'ENOENT') throw new KioskError('The supervised kiosk is not running on this Pi.', 503);
            throw error;
        }
        if (!Number.isSafeInteger(pid) || pid <= 1 || !isRunning(pid)) {
            throw new KioskError('The supervised kiosk is not running on this Pi.', 503);
        }
        try {
            writeFileSync(join(stateDirectory, 'kiosk-maintenance-request'), '', { mode: 0o600, flag: 'wx' });
        } catch (error) {
            if (error.code === 'EEXIST') throw new KioskError('A maintenance request is already pending.', 409);
            throw error;
        }
    }

    return { setPin, requestMaintenance };
}

const kioskManager = createKioskManager();
export { KioskError, createKioskManager, kioskManager };
