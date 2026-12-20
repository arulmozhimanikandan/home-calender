import { db } from '../database.mjs';
import { AppleError, connectICloud, readCalendarEvents } from './apple-client.mjs';
import { eventRange } from '../../calender/event-time.mjs';
import { encrypt, decrypt } from './credentials.mjs';
import { replaceImportedEvents } from './imported-events.mjs';

const busyProfiles = new Set();

async function locked(profileId, operation) {
    if (busyProfiles.has(profileId)) throw new AppleError('An iCloud operation is already in progress.', 409);
    busyProfiles.add(profileId);
    try {
        return await operation();
    } finally {
        busyProfiles.delete(profileId);
    }
}

function getAppleSettings(profileId) {
    const connection = db.prepare(`
        SELECT email, calendars, selected_calendars, last_synced, last_error
        FROM apple_connections WHERE profile_id = ?
    `).get(profileId);
    if (!connection) return { connected: false, calendars: [], selected_calendars: [] };
    return {
        connected: true, email: connection.email, calendars: JSON.parse(connection.calendars),
        selected_calendars: JSON.parse(connection.selected_calendars),
        last_synced: connection.last_synced, last_error: connection.last_error,
        display_time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
}

async function connectApple(profileId, email, password) {
    return locked(profileId, async () => {
        const { calendars } = await connectICloud(email, password);
        const choices = calendars.map(calendar => ({
            id: calendar.url,
            name: typeof calendar.displayName === 'string' ? calendar.displayName : 'iCloud calendar',
        }));
        const encrypted = encrypt(password);
        db.exec('BEGIN');
        try {
            db.prepare("DELETE FROM calendar WHERE source = 'apple' AND created_by = ?").run(profileId);
            db.prepare(`
                INSERT INTO apple_connections (profile_id, email, credentials, calendars)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(profile_id) DO UPDATE SET
                    email = excluded.email, credentials = excluded.credentials, calendars = excluded.calendars,
                    selected_calendars = '[]', last_synced = NULL, last_error = NULL
            `).run(profileId, email, encrypted, JSON.stringify(choices));
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
        return getAppleSettings(profileId);
    });
}

async function syncApple(profileId, selectedIds) {
    return locked(profileId, async () => {
        const connection = db.prepare('SELECT * FROM apple_connections WHERE profile_id = ?').get(profileId);
        if (!connection) throw new AppleError('Connect an iCloud account first.', 400);
        const selected = selectedIds === undefined ? JSON.parse(connection.selected_calendars) : selectedIds;
        if (!Array.isArray(selected) || selected.length > 20 || selected.some(id => typeof id !== 'string')) {
            throw new AppleError('Select up to 20 iCloud calendars.', 400);
        }
        const cached = JSON.parse(connection.calendars);
        if (selected.some(id => !cached.some(calendar => calendar.id === id))) {
            throw new AppleError('Select calendars from this account only.', 400);
        }
        const from = new Date();
        from.setHours(0, 0, 0, 0);
        from.setDate(from.getDate() - 30);
        const to = new Date();
        to.setHours(0, 0, 0, 0);
        to.setDate(to.getDate() + 180);
        const imported = [];
        let choices = cached;
        try {
            if (selected.length) {
                const { client, calendars } = await connectICloud(connection.email, decrypt(connection.credentials));
                choices = calendars.map(calendar => ({
                    id: calendar.url, name: typeof calendar.displayName === 'string' ? calendar.displayName : 'iCloud calendar',
                }));
                for (const id of new Set(selected)) {
                    const calendar = calendars.find(candidate => candidate.url === id);
                    if (!calendar) throw new AppleError('A selected calendar is no longer available. Reconnect to refresh the list.', 400);
                    imported.push(...await readCalendarEvents(client, calendar, from, to));
                    if (imported.length > 10000) throw new AppleError('Too many events in the selected calendars.', 400);
                }
            }
            for (const event of imported) eventRange(event);
        } catch (error) {
            db.prepare('UPDATE apple_connections SET last_error = ? WHERE profile_id = ?')
                .run('Import failed. Existing events have been kept; check the connection and selected calendars.', profileId);
            throw error;
        }
        replaceImportedEvents(profileId, 'apple', imported, () => {
            db.prepare(`
                UPDATE apple_connections SET calendars = ?, selected_calendars = ?, last_synced = ?, last_error = NULL
                WHERE profile_id = ?
            `).run(JSON.stringify(choices), JSON.stringify([...new Set(selected)]), new Date().toISOString(), profileId);
        });
        return { ...getAppleSettings(profileId), imported: imported.length };
    });
}

async function disconnectApple(profileId) {
    return locked(profileId, async () => {
        db.exec('BEGIN');
        try {
            db.prepare("DELETE FROM calendar WHERE source = 'apple' AND created_by = ?").run(profileId);
            db.prepare('DELETE FROM apple_connections WHERE profile_id = ?').run(profileId);
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    });
}

export { getAppleSettings, connectApple, syncApple, disconnectApple };
