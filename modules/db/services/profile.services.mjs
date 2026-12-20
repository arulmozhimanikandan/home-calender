import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { db } from '../database.mjs';

const publicColumns = 'id, name, calendar_color, avatar';

function getProfiles() {
    return db.prepare(`SELECT ${publicColumns} FROM profiles ORDER BY id`).all();
}

function getProfile(id) {
    return db.prepare(`SELECT ${publicColumns} FROM profiles WHERE id = ?`).get(id);
}

function createProfile({ name, calendar_color, avatar, pin }) {
    const salt = randomBytes(16).toString('hex');
    const hash = scryptSync(pin, salt, 64).toString('hex');
    const result = db.prepare(`
        INSERT INTO profiles (name, calendar_color, avatar, pin_salt, pin_hash)
        VALUES (?, ?, ?, ?, ?)
    `).run(name.trim(), calendar_color, avatar, salt, hash);
    return getProfile(Number(result.lastInsertRowid));
}

function verifyPin(id, pin) {
    const profile = db.prepare('SELECT pin_salt, pin_hash FROM profiles WHERE id = ?').get(id);
    if (!profile) return false;
    const supplied = scryptSync(pin, profile.pin_salt, 64);
    return timingSafeEqual(supplied, Buffer.from(profile.pin_hash, 'hex'));
}

export { getProfiles, getProfile, createProfile, verifyPin };
