import { db } from '../database.mjs';
import { encrypt, decrypt } from './credentials.mjs';
import { replaceImportedEvents } from './imported-events.mjs';
import { eventRange } from '../../calender/event-time.mjs';
import {
    GoogleError, exchangeGoogleCode, refreshGoogleAccess, listGoogleCalendars, readGoogleEvents,
} from './google-client.mjs';

const busyProfiles = new Set();

async function locked(profileId, operation) {
    if (busyProfiles.has(profileId)) throw new GoogleError('A Google operation is already in progress.', 409);
    busyProfiles.add(profileId);
    try {
        return await operation();
    } finally {
        busyProfiles.delete(profileId);
    }
}

function getGoogleSettings(profileId) {
    const connection = db.prepare(`
        SELECT calendars, selected_calendars, last_synced, last_error FROM google_connections WHERE profile_id = ?
    `).get(profileId);
    return connection ? {
        connected: true, calendars: JSON.parse(connection.calendars),
        selected_calendars: JSON.parse(connection.selected_calendars),
        last_synced: connection.last_synced, last_error: connection.last_error,
        display_time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    } : { connected: false, calendars: [], selected_calendars: [] };
}

async function connectGoogle(profileId, code, verifier) {
    return locked(profileId, async () => {
        const tokens = await exchangeGoogleCode(code, verifier);
        const calendars = await listGoogleCalendars(tokens.access_token);
        const credentials = encrypt(tokens.refresh_token);
        db.exec('BEGIN');
        try {
            db.prepare("DELETE FROM calendar WHERE source = 'google' AND created_by = ?").run(profileId);
            db.prepare(`
                INSERT INTO google_connections (profile_id, credentials, calendars) VALUES (?, ?, ?)
                ON CONFLICT(profile_id) DO UPDATE SET credentials = excluded.credentials, calendars = excluded.calendars,
                    selected_calendars = '[]', last_synced = NULL, last_error = NULL
            `).run(profileId, credentials, JSON.stringify(calendars));
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
        return getGoogleSettings(profileId);
    });
}

async function syncGoogle(profileId, selectedIds) {
    return locked(profileId, async () => {
        const connection = db.prepare('SELECT * FROM google_connections WHERE profile_id = ?').get(profileId);
        if (!connection) throw new GoogleError('Connect a Google account first.', 400);
        const selected = selectedIds === undefined ? JSON.parse(connection.selected_calendars) : selectedIds;
        if (!Array.isArray(selected) || selected.length > 20 || selected.some(id => typeof id !== 'string')) {
            throw new GoogleError('Select up to 20 Google calendars.', 400);
        }
        let calendars = JSON.parse(connection.calendars);
        if (selected.some(id => !calendars.some(calendar => calendar.id === id))) {
            throw new GoogleError('Select calendars from this Google account only.', 400);
        }
        const imported = [];
        try {
            if (selected.length) {
                const tokens = await refreshGoogleAccess(decrypt(connection.credentials));
                if (tokens.refresh_token) {
                    db.prepare('UPDATE google_connections SET credentials = ? WHERE profile_id = ?')
                        .run(encrypt(tokens.refresh_token), profileId);
                }
                calendars = await listGoogleCalendars(tokens.access_token);
                const from = new Date();
                from.setHours(0, 0, 0, 0);
                from.setDate(from.getDate() - 30);
                const to = new Date();
                to.setHours(0, 0, 0, 0);
                to.setDate(to.getDate() + 180);
                for (const id of new Set(selected)) {
                    if (!calendars.some(calendar => calendar.id === id)) {
                        throw new GoogleError('A selected Google calendar is no longer available. Reconnect to refresh the list.', 400);
                    }
                    imported.push(...await readGoogleEvents(tokens.access_token, id, from, to));
                    if (imported.length > 10000) throw new GoogleError('Too many Google events in the selected calendars.', 400);
                }
            }
            for (const event of imported) eventRange(event);
        } catch (error) {
            db.prepare('UPDATE google_connections SET last_error = ? WHERE profile_id = ?')
                .run('Google import failed. Existing events have been kept; check the connection and selection.', profileId);
            throw error;
        }
        replaceImportedEvents(profileId, 'google', imported, () => {
            db.prepare(`
                UPDATE google_connections SET calendars = ?, selected_calendars = ?, last_synced = ?, last_error = NULL
                WHERE profile_id = ?
            `).run(JSON.stringify(calendars), JSON.stringify([...new Set(selected)]), new Date().toISOString(), profileId);
        });
        return { ...getGoogleSettings(profileId), imported: imported.length };
    });
}

async function disconnectGoogle(profileId) {
    return locked(profileId, async () => {
        db.exec('BEGIN');
        try {
            db.prepare("DELETE FROM calendar WHERE source = 'google' AND created_by = ?").run(profileId);
            db.prepare('DELETE FROM google_connections WHERE profile_id = ?').run(profileId);
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    });
}

export { getGoogleSettings, connectGoogle, syncGoogle, disconnectGoogle };
