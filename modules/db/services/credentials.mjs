import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { db, dataDirectory } from '../database.mjs';

class CredentialError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CredentialError';
        this.status = 500;
    }
}

function encryptionKey() {
    const file = new URL('calendar.key', dataDirectory);
    if (!existsSync(file)) {
        const existing = db.prepare(`
            SELECT 1 FROM apple_connections UNION ALL SELECT 1 FROM google_connections LIMIT 1
        `).get();
        if (existing) {
            throw new CredentialError('The calendar encryption key is missing. Restore it from backup before reconnecting.');
        }
        writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 });
    }
    const key = readFileSync(file);
    if (key.length !== 32) throw new CredentialError('The calendar encryption key is invalid. Restore it from backup.');
    return key;
}

function encrypt(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return JSON.stringify({ iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') });
}

function decrypt(value) {
    const stored = JSON.parse(value);
    const cipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(stored.iv, 'base64'));
    cipher.setAuthTag(Buffer.from(stored.tag, 'base64'));
    return Buffer.concat([cipher.update(Buffer.from(stored.data, 'base64')), cipher.final()]).toString('utf8');
}

export { CredentialError, encrypt, decrypt };
