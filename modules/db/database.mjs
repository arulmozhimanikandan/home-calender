import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dataDirectory = new URL('../family-calendar-data/', import.meta.url);
mkdirSync(dataDirectory, { recursive: true });

const dbPath = fileURLToPath(new URL('calendar.sqlite', dataDirectory));
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
    CREATE TABLE IF NOT EXISTS profiles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        calendar_color TEXT NOT NULL,
        avatar TEXT NOT NULL,
        pin_salt TEXT NOT NULL,
        pin_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS apple_connections (
        profile_id INTEGER PRIMARY KEY REFERENCES profiles(id),
        email TEXT NOT NULL,
        credentials TEXT NOT NULL,
        calendars TEXT NOT NULL,
        selected_calendars TEXT NOT NULL DEFAULT '[]',
        last_synced TEXT,
        last_error TEXT
    );
    CREATE TABLE IF NOT EXISTS google_connections (
        profile_id INTEGER PRIMARY KEY REFERENCES profiles(id),
        credentials TEXT NOT NULL,
        calendars TEXT NOT NULL,
        selected_calendars TEXT NOT NULL DEFAULT '[]',
        last_synced TEXT,
        last_error TEXT
    );
    CREATE TABLE IF NOT EXISTS calendar (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date TEXT NOT NULL,
        hour INTEGER NOT NULL,
        minute INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        location TEXT NOT NULL DEFAULT '',
        end_date TEXT,
        end_hour INTEGER,
        end_minute INTEGER,
        created_by INTEGER REFERENCES profiles(id),
        category TEXT NOT NULL DEFAULT 'family',
        source TEXT NOT NULL DEFAULT 'local',
        external_calendar_id TEXT,
        external_event_id TEXT,
        all_day INTEGER NOT NULL DEFAULT 0
    );
`);

const columns = new Set(db.prepare('PRAGMA table_info(calendar)').all().map(column => column.name));
db.exec('BEGIN');
try {
    for (const [name, type] of [
        ['end_date', 'TEXT'], ['end_hour', 'INTEGER'], ['end_minute', 'INTEGER'],
        ['created_by', 'INTEGER REFERENCES profiles(id)'],
        ['category', "TEXT NOT NULL DEFAULT 'family'"],
        ['source', "TEXT NOT NULL DEFAULT 'local'"],
        ['external_calendar_id', 'TEXT'], ['external_event_id', 'TEXT'],
        ['all_day', 'INTEGER NOT NULL DEFAULT 0'],
    ]) {
        if (!columns.has(name)) {
            db.exec(`ALTER TABLE calendar ADD COLUMN ${name} ${type}`);
        }
    }
    db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS calendar_external_event
        ON calendar (source, created_by, external_calendar_id, external_event_id)
    `);
    db.exec('COMMIT');
} catch (error) {
    db.exec('ROLLBACK');
    throw error;
}

export { db, dataDirectory };