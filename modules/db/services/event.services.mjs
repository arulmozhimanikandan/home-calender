import { db } from '../database.mjs';

function createEvent({ title, description = '', location = '', date, hour, minute, end_date, end_hour, end_minute, created_by = null, category = 'family' }) {
    const stmt = db.prepare(`
        INSERT INTO calendar (date, hour, minute, title, description, location, end_date, end_hour, end_minute, created_by, category)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    return stmt.run(date, Number(hour), Number(minute), title, description, location,
        end_date, Number(end_hour), Number(end_minute), created_by, category).lastInsertRowid;
}

function getEvents() {
    const stmt = db.prepare(`
        SELECT calendar.*, profiles.name AS creator_name, profiles.calendar_color AS creator_color
        FROM calendar LEFT JOIN profiles ON calendar.created_by = profiles.id
    `);
    return stmt.all();
}

function updateEvent(id, { title, description = '', location = '', date, hour, minute, end_date, end_hour, end_minute, category = 'family' }) {
    const stmt = db.prepare(`
        UPDATE calendar
        SET date = ?, hour = ?, minute = ?, title = ?, description = ?, location = ?,
            end_date = ?, end_hour = ?, end_minute = ?, category = ?
        WHERE id = ? AND source = 'local'
    `);
    return stmt.run(date, Number(hour), Number(minute), title, description, location,
        end_date, Number(end_hour), Number(end_minute), category, id).changes;
}

function getEventSource(id) {
    return db.prepare('SELECT source FROM calendar WHERE id = ?').get(id)?.source;
}

export { createEvent, getEvents, updateEvent, getEventSource };

