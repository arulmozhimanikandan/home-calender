import { db } from '../database.mjs';

function replaceImportedEvents(profileId, source, events, saveSettings) {
    const upsert = db.prepare(`
        INSERT INTO calendar (
            title, description, location, date, hour, minute, end_date, end_hour, end_minute,
            created_by, source, external_calendar_id, external_event_id, all_day, category
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'family')
        ON CONFLICT(source, created_by, external_calendar_id, external_event_id) DO UPDATE SET
            title = excluded.title, description = excluded.description, location = excluded.location,
            date = excluded.date, hour = excluded.hour, minute = excluded.minute,
            end_date = excluded.end_date, end_hour = excluded.end_hour, end_minute = excluded.end_minute,
            all_day = excluded.all_day
    `);
    const seen = new Set(events.map(event => JSON.stringify([event.external_calendar_id, event.external_event_id])));
    db.exec('BEGIN');
    try {
        for (const event of events) {
            upsert.run(event.title, event.description, event.location, event.date, event.hour, event.minute,
                event.end_date, event.end_hour, event.end_minute, profileId, source, event.external_calendar_id,
                event.external_event_id, event.all_day);
        }
        const existing = db.prepare(`
            SELECT id, external_calendar_id, external_event_id FROM calendar WHERE source = ? AND created_by = ?
        `).all(source, profileId);
        const remove = db.prepare('DELETE FROM calendar WHERE id = ?');
        for (const event of existing) {
            if (!seen.has(JSON.stringify([event.external_calendar_id, event.external_event_id]))) remove.run(event.id);
        }
        saveSettings();
        db.exec('COMMIT');
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}

export { replaceImportedEvents };
