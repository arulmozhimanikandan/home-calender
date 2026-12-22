import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { request as httpRequest } from 'node:http';
import { eventRange } from '../../calender/event-time.mjs';

test('event times support overnight and month/year boundaries', () => {
    const range = eventRange({
        date: '2026-12-31', hour: '23', minute: '30',
        end_date: '2027-01-01', end_hour: '1', end_minute: '0',
    });
    assert.equal(range.end - range.start, 90);
});

test('event times reject invalid dates, missing times and non-positive durations', () => {
    const event = {
        date: '2026-12-20', hour: 14, minute: 9,
        end_date: '2026-12-20', end_hour: 15, end_minute: 9,
    };
    for (const changes of [
        { date: '2026-02-30' }, { hour: '' }, { hour: null }, { hour: 24 },
        { minute: 60 }, { end_date: undefined }, { end_hour: 14 },
        { end_date: '2026-12-19' },
    ]) {
        assert.throws(() => eventRange({ ...event, ...changes }));
    }
    assert.equal(eventRange(event).end - eventRange(event).start, 60);
});

test('migration preserves old records and saves and reads new end times', async t => {
    const directory = mkdtempSync(join(tmpdir(), 'family-calendar-test-'));
    const databasePath = join(directory, 'calendar.sqlite');
    let db;
    let server;
    try {
        db = new DatabaseSync(databasePath);
        db.exec(`
            CREATE TABLE calendar (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL, hour INTEGER NOT NULL, minute INTEGER NOT NULL,
                title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
                location TEXT NOT NULL DEFAULT ''
            );
            INSERT INTO calendar (date, hour, minute, title)
            VALUES ('2026-12-20', 10, 0, 'Existing');
        `);
        db.close();
        db = undefined;

        const original = readFileSync(new URL('../database.mjs', import.meta.url), 'utf8');
        const source = original.replace(
            /const dataDirectory = new URL\([^;]+;/,
            `const dataDirectory = new URL(${JSON.stringify(pathToFileURL(`${directory}/`).href)});`
        );
        const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
        ({ db } = await import(moduleUrl));
        const serviceSource = readFileSync(new URL('./event.services.mjs', import.meta.url), 'utf8')
            .replace("'../database.mjs'", JSON.stringify(moduleUrl));
        const serviceUrl = `data:text/javascript;base64,${Buffer.from(serviceSource).toString('base64')}`;
        const service = await import(serviceUrl);
        service.createEvent({
            title: 'Overnight', date: '2026-12-20', hour: '23', minute: '30',
            end_date: '2026-12-21', end_hour: '1', end_minute: '0',
        });
        const events = service.getEvents();
        assert.equal(events.length, 2);
        assert.equal(events[0].title, 'Existing');
        assert.equal(events[0].end_date, null);
        assert.equal(events[0].category, 'family');
        assert.equal(events[1].end_date, '2026-12-21');
        assert.equal(events[1].end_hour, 1);
        assert.equal(events[1].end_minute, 0);

        const profileSource = readFileSync(new URL('./profile.services.mjs', import.meta.url), 'utf8')
            .replace("'../database.mjs'", JSON.stringify(moduleUrl));
        const profileUrl = `data:text/javascript;base64,${Buffer.from(profileSource).toString('base64')}`;
        const appleClientUrl = import.meta.resolve('./apple-client.mjs');
        const mockSource = `
            import { AppleError } from ${JSON.stringify(appleClientUrl)};
            export { AppleError };
            export const state = { events: [], fail: false };
            export async function connectICloud(email, password) {
                if (password !== 'abcd-efgh-ijkl-mnop') throw new AppleError('Incorrect decrypted password.');
                return { client: {}, calendars: [{ url: 'https://p01-caldav.icloud.com/family/', displayName: 'Family' }] };
            }
            export async function readCalendarEvents() {
                if (state.fail) throw new AppleError('Import failed; previous events were kept.');
                return state.events;
            }
        `;
        const mockUrl = `data:text/javascript;base64,${Buffer.from(mockSource).toString('base64')}`;
        const { state } = await import(mockUrl);
        const credentialsSource = readFileSync(new URL('./credentials.mjs', import.meta.url), 'utf8')
            .replace("'../database.mjs'", JSON.stringify(moduleUrl));
        const credentialsUrl = `data:text/javascript;base64,${Buffer.from(credentialsSource).toString('base64')}`;
        const cacheSource = readFileSync(new URL('./imported-events.mjs', import.meta.url), 'utf8')
            .replace("'../database.mjs'", JSON.stringify(moduleUrl));
        const cacheUrl = `data:text/javascript;base64,${Buffer.from(cacheSource).toString('base64')}`;
        const appleSource = readFileSync(new URL('./apple.services.mjs', import.meta.url), 'utf8')
            .replace("'../database.mjs'", JSON.stringify(moduleUrl))
            .replace("'./apple-client.mjs'", JSON.stringify(mockUrl))
            .replace("'./credentials.mjs'", JSON.stringify(credentialsUrl))
            .replace("'./imported-events.mjs'", JSON.stringify(cacheUrl))
            .replace("'../../calender/event-time.mjs'", JSON.stringify(import.meta.resolve('../../calender/event-time.mjs')));
        const appleUrl = `data:text/javascript;base64,${Buffer.from(appleSource).toString('base64')}`;
        const appleService = await import(appleUrl);
        const googleClientUrl = import.meta.resolve('./google-client.mjs');
        const googleMockSource = `
            import { GoogleError } from ${JSON.stringify(googleClientUrl)};
            export { GoogleError };
            export const state = { events: [], fail: false, exchanges: 0 };
            export async function exchangeGoogleCode(code) {
                state.exchanges++;
                if (code === 'bad-code') throw new GoogleError('Google connection failed.');
                return { access_token: 'test-access', refresh_token: 'test-refresh' };
            }
            export async function refreshGoogleAccess(token) {
                if (token !== 'test-refresh') throw new GoogleError('Incorrect decrypted refresh token.');
                return { access_token: 'test-access' };
            }
            export async function listGoogleCalendars() { return [{id: 'google-family', name: 'Family'}]; }
            export async function readGoogleEvents() {
                if (state.fail) throw new GoogleError('Google import failed; previous events were kept.');
                if (state.pause) await state.pause;
                return state.events;
            }
        `;
        const googleMockUrl = `data:text/javascript;base64,${Buffer.from(googleMockSource).toString('base64')}`;
        const { state: googleState } = await import(googleMockUrl);
        const googleSource = readFileSync(new URL('./google.services.mjs', import.meta.url), 'utf8')
            .replace("'../database.mjs'", JSON.stringify(moduleUrl))
            .replace("'./credentials.mjs'", JSON.stringify(credentialsUrl))
            .replace("'./imported-events.mjs'", JSON.stringify(cacheUrl))
            .replace("'./google-client.mjs'", JSON.stringify(googleMockUrl))
            .replace("'../../calender/event-time.mjs'", JSON.stringify(import.meta.resolve('../../calender/event-time.mjs')));
        const googleUrl = `data:text/javascript;base64,${Buffer.from(googleSource).toString('base64')}`;
        const googleService = await import(googleUrl);
        const updateMockSource = `
            export class UpdateError extends Error {
                constructor(message, status) { super(message); this.status = status; }
            }
            export const state = { installs: [], checks: [] };
            export const updateManager = {
                async status() { return { current_version: '1.0.0', configured: true }; },
                async check(profileId) { state.checks.push(profileId); return { version: '1.1.0' }; },
                async install(profileId, confirmation) {
                    if (confirmation !== 'a'.repeat(64)) throw new UpdateError('Expired confirmation.', 409);
                    state.installs.push({ profileId, confirmation });
                    return { token: confirmation, version: '1.1.0' };
                },
                async progress(token) {
                    if (token !== 'a'.repeat(64)) throw new UpdateError('Update job not found.', 404);
                    return { state: 'installing', version: '1.1.0', message: 'Installing fixture.' };
                },
            };
        `;
        const updateMockUrl = `data:text/javascript;base64,${Buffer.from(updateMockSource).toString('base64')}`;
        const { state: updateState } = await import(updateMockUrl);
        const kioskMockSource = `
            export class KioskError extends Error {
                constructor(message, status) { super(message); this.status = status; }
            }
            export const state = { requests: [] };
            export const kioskManager = {
                requestMaintenance(pin) {
                    if (pin !== '123456') throw new KioskError('Incorrect owner PIN.', 401);
                    state.requests.push(pin);
                },
            };
        `;
        const kioskMockUrl = `data:text/javascript;base64,${Buffer.from(kioskMockSource).toString('base64')}`;
        const { state: kioskState } = await import(kioskMockUrl);
        process.env.GOOGLE_CLIENT_ID = 'test-client';
        process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
        const serverSource = readFileSync(new URL('../../../server.mjs', import.meta.url), 'utf8')
            .replace("'express'", JSON.stringify(import.meta.resolve('express')))
            .replace("'./modules/db/services/event.services.mjs'", JSON.stringify(serviceUrl))
            .replace("'./modules/db/services/profile.services.mjs'", JSON.stringify(profileUrl))
            .replace("'./modules/db/services/apple.services.mjs'", JSON.stringify(appleUrl))
            .replace("'./modules/db/services/apple-client.mjs'", JSON.stringify(appleClientUrl))
            .replace("'./modules/db/services/credentials.mjs'", JSON.stringify(credentialsUrl))
            .replace("'./modules/db/services/google.services.mjs'", JSON.stringify(googleUrl))
            .replace("'./modules/db/services/google-client.mjs'", JSON.stringify(googleClientUrl))
            .replace("'./modules/db/services/updates.services.mjs'", JSON.stringify(updateMockUrl))
            .replace("'./modules/db/services/kiosk.services.mjs'", JSON.stringify(kioskMockUrl))
            .replace("'./modules/calender/event-time.mjs'", JSON.stringify(import.meta.resolve('../../calender/event-time.mjs')))
            .replace("'./modules/calender/categories.mjs'", JSON.stringify(import.meta.resolve('../../calender/categories.mjs')))
            .replace("existsSync('.calendar-maintenance')", `existsSync(${JSON.stringify(join(directory, 'maintenance-marker'))})`)
            .replace(/\napp\.listen\([\s\S]*$/, '\nexport { app };\n');
        const { app } = await import(`data:text/javascript;base64,${Buffer.from(serverSource).toString('base64')}`);
        await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
        const url = `http://127.0.0.1:${server.address().port}/events`;
        const origin = `http://127.0.0.1:${server.address().port}`;
        const kioskHeaders = { 'Content-Type': 'application/json', 'X-Calendar-Request': 'kiosk-maintenance', Host: 'localhost:3000' };
        const requestKiosk = (headers, body) => new Promise((resolve, reject) => {
            const req = httpRequest(`${origin}/kiosk/maintenance`, { method: 'POST', headers }, res => {
                res.resume();
                res.on('end', () => resolve(res));
            });
            req.on('error', reject);
            req.end(JSON.stringify({ pin: body }));
        });
        for (const extra of [
            { Host: 'other.invalid:3000' },
            { Origin: 'http://other.invalid' },
            { 'Sec-Fetch-Site': 'cross-site' },
            { 'X-Calendar-Request': 'wrong' },
        ]) {
            assert.equal((await requestKiosk({ ...kioskHeaders, ...extra }, '123456')).statusCode, 403);
        }
        assert.equal((await requestKiosk(kioskHeaders, '000000')).statusCode, 401);
        const maintenanceResponse = await requestKiosk({ ...kioskHeaders, Origin: 'http://localhost:3000' }, '123456');
        assert.equal(maintenanceResponse.statusCode, 202);
        assert.equal(maintenanceResponse.headers['cache-control'], 'no-store');
        assert.deepEqual(kioskState.requests, ['123456']);
        const healthResponse = await fetch(`${origin}/health`);
        assert.equal(healthResponse.status, 200);
        assert.equal(healthResponse.headers.get('cache-control'), 'no-store');
        assert.equal((await healthResponse.json()).version, JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url))).version);
        writeFileSync(join(directory, 'maintenance-marker'), 'Maintenance test');
        assert.equal((await fetch(`${origin}/events`)).status, 503);
        assert.equal((await fetch(`${origin}/events`, { method: 'POST' })).status, 503);
        assert.equal((await fetch(`${origin}/index.mjs`)).status, 503);
        assert.equal((await fetch(`${origin}/health`)).status, 200);
        const progressResponse = await fetch(`${origin}/updates/progress`, {
            headers: { 'X-Update-Token': 'a'.repeat(64) },
        });
        assert.equal(progressResponse.status, 200);
        assert.equal(progressResponse.headers.get('cache-control'), 'no-store');
        assert.equal((await progressResponse.json()).state, 'installing');
        rmSync(join(directory, 'maintenance-marker'));
        assert.equal((await fetch(`${origin}/updates/progress`)).status, 404);
        for (const [path, method] of [
            ['/settings/updates', 'GET'],
            ['/settings/updates/check', 'POST'],
            ['/settings/updates/install', 'POST'],
        ]) {
            assert.equal((await fetch(`${origin}${path}`, { method })).status, 401);
        }
        const realFetch = globalThis.fetch;
        const realNow = Date.now.bind(Date);
        let probeCalls = 0;
        let probeOnline = true;
        const fetchMock = t.mock.method(globalThis, 'fetch', (input, options) => {
            if (input === 'https://www.gstatic.com/generate_204') {
                probeCalls++;
                assert.equal(options.redirect, 'error');
                if (!probeOnline) return Promise.reject(new Error('Offline test'));
                return Promise.resolve(new Response(null, { status: 204 }));
            }
            return realFetch(input, options);
        });
        const connectivityResponse = await fetch(`${origin}/connectivity`);
        assert.equal(connectivityResponse.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await connectivityResponse.json(), { online: true });
        await fetch(`${origin}/connectivity`);
        assert.equal(probeCalls, 1);
        probeOnline = false;
        const timeMock = t.mock.method(Date, 'now', () => realNow() + 20000);
        assert.deepEqual(await (await fetch(`${origin}/connectivity`)).json(), { online: false });
        assert.equal(probeCalls, 2);
        timeMock.mock.restore();
        fetchMock.mock.restore();
        process.env.GOOGLE_REDIRECT_URI = `${origin}/settings/google/callback`;
        const jsonHeaders = { 'Content-Type': 'application/json' };
        assert.equal((await fetch(url, {
            method: 'POST', headers: jsonHeaders, body: '{}',
        })).status, 401);
        const setup = await fetch(`${origin}/profiles`, {
            method: 'POST', headers: jsonHeaders,
            body: JSON.stringify({ name: 'Test member', calendar_color: '#007bff', avatar: 'cat', pin: '123456' }),
        });
        assert.equal(setup.status, 201);
        const profile = (await setup.json()).profile;
        let cookie = setup.headers.get('set-cookie').split(';')[0];
        assert.match(setup.headers.get('set-cookie'), /HttpOnly/);
        assert.match(setup.headers.get('set-cookie'), /SameSite=Strict/);
        const listed = await (await fetch(`${origin}/profiles`)).json();
        assert.equal(listed[0].name, 'Test member');
        assert.equal(listed[0].pin_hash, undefined);
        assert.equal(listed[0].pin_salt, undefined);
        const stored = db.prepare('SELECT pin_salt, pin_hash FROM profiles WHERE id = ?').get(profile.id);
        assert.notEqual(stored.pin_hash, '123456');
        assert.equal(stored.pin_hash.length, 128);
        assert.equal((await fetch(`${origin}/profiles`, {
            method: 'POST', headers: jsonHeaders,
            body: JSON.stringify({ name: 'Other', calendar_color: '#007bff', avatar: 'cat', pin: '123456' }),
        })).status, 401);
        const wrongPin = await fetch(`${origin}/session`, {
            method: 'POST', headers: jsonHeaders, body: JSON.stringify({ profile_id: profile.id, pin: '654321' }),
        });
        assert.equal(wrongPin.status, 401);
        const login = await fetch(`${origin}/session`, {
            method: 'POST', headers: { ...jsonHeaders, Cookie: cookie },
            body: JSON.stringify({ profile_id: profile.id, pin: '123456' }),
        });
        assert.equal(login.status, 200);
        const oldCookie = cookie;
        cookie = login.headers.get('set-cookie').split(';')[0];
        assert.equal((await (await fetch(`${origin}/session`, { headers: { Cookie: oldCookie } })).json()).profile, null);
        const headers = { ...jsonHeaders, Cookie: cookie };
        assert.equal((await (await fetch(`${origin}/session`, { headers })).json()).profile.id, profile.id);
        const updateStatus = await fetch(`${origin}/settings/updates`, { headers });
        assert.equal(updateStatus.status, 200);
        assert.equal(updateStatus.headers.get('cache-control'), 'no-store');
        for (const extraHeaders of [
            {},
            { 'X-Calendar-Request': 'update', Origin: 'https://other.invalid' },
            { 'X-Calendar-Request': 'update', 'Sec-Fetch-Site': 'cross-site' },
        ]) {
            for (const action of ['check', 'install']) {
                assert.equal((await fetch(`${origin}/settings/updates/${action}`, {
                    method: 'POST', headers: { ...headers, ...extraHeaders }, body: '{}',
                })).status, 403);
            }
        }
        assert.equal(updateState.checks.length, 0);
        assert.equal(updateState.installs.length, 0);
        const updateHeaders = { ...headers, 'X-Calendar-Request': 'update', Origin: origin };
        assert.equal((await fetch(`${origin}/settings/updates/check`, {
            method: 'POST', headers: updateHeaders,
        })).status, 200);
        assert.deepEqual(updateState.checks, [profile.id]);
        assert.equal((await fetch(`${origin}/settings/updates/install`, {
            method: 'POST', headers: updateHeaders, body: '{"confirmation":"expired"}',
        })).status, 409);
        const installation = await fetch(`${origin}/settings/updates/install`, {
            method: 'POST', headers: updateHeaders,
            body: JSON.stringify({ confirmation: 'a'.repeat(64) }),
        });
        assert.equal(installation.status, 202);
        assert.deepEqual(updateState.installs, [{ profileId: profile.id, confirmation: 'a'.repeat(64) }]);
        assert.equal((await (await fetch(`${origin}/updates/progress`, {
            headers: { 'X-Update-Token': (await installation.json()).token },
        })).json()).state, 'installing');
        for (const path of ['/modules/db/database.mjs', '/modules/family-calendar-data/calendar.sqlite', '/modules/family-calendar-data/calendar.key']) {
            assert.equal((await fetch(`${origin}${path}`)).status, 404);
        }
        const details = {
            title: 'API event', date: '2026-12-31', hour: '23', minute: '30',
            end_date: '2027-01-01', end_hour: '0', end_minute: '30',
            category: 'school',
        };
        const invalidResponse = await fetch(url, {
            method: 'POST', headers,
            body: JSON.stringify({ ...details, end_date: '2026-12-30' }),
        });
        assert.equal(invalidResponse.status, 400);
        assert.equal(service.getEvents().length, 2);
        const response = await fetch(url, {
            method: 'POST', headers,
            body: JSON.stringify({ ...details, created_by: 999 }),
        });
        assert.equal(response.status, 201);
        const saved = await response.json();
        const allEvents = await (await fetch(url)).json();
        assert.equal(allEvents.length, 3);
        assert.equal(allEvents.find(event => event.id === saved.id).end_date, '2027-01-01');
        assert.equal(allEvents.find(event => event.id === saved.id).created_by, profile.id);
        assert.equal(allEvents.find(event => event.id === saved.id).category, 'school');
        const edited = { ...details, title: 'Edited event', end_hour: '2', end_minute: '45', category: 'work' };
        const updatedResponse = await fetch(`${url}/${saved.id}`, {
            method: 'PUT', headers,
            body: JSON.stringify(edited),
        });
        assert.equal(updatedResponse.status, 200);
        const updatedEvents = await (await fetch(url)).json();
        assert.equal(updatedEvents.length, 3);
        assert.equal(updatedEvents.find(event => event.id === saved.id).title, 'Edited event');
        assert.equal(updatedEvents.find(event => event.id === saved.id).end_hour, 2);
        assert.equal(updatedEvents.find(event => event.id === saved.id).category, 'work');
        for (const [id, body, status] of [
            [saved.id, { ...edited, end_date: '2026-12-30' }, 400],
            [999, edited, 404],
            ['invalid', edited, 400],
            [saved.id, { ...edited, category: 'unknown' }, 400],
            [saved.id, { ...edited, category: ['family'] }, 400],
        ]) {
            const rejected = await fetch(`${url}/${id}`, {
                method: 'PUT', headers,
                body: JSON.stringify(body),
            });
            assert.equal(rejected.status, status);
        }
        assert.equal(service.getEvents().length, 3);
        assert.equal(service.getEvents().find(event => event.id === saved.id).title, 'Edited event');
        const otherResponse = await fetch(`${origin}/profiles`, {
            method: 'POST', headers,
            body: JSON.stringify({ name: 'Other member', calendar_color: '#ff0000', avatar: 'owl', pin: '222222' }),
        });
        assert.equal(otherResponse.status, 201);
        const other = (await otherResponse.json()).profile;
        const otherLogin = await fetch(`${origin}/session`, {
            method: 'POST', headers: jsonHeaders,
            body: JSON.stringify({ profile_id: other.id, pin: '222222' }),
        });
        const otherHeaders = { ...jsonHeaders, Cookie: otherLogin.headers.get('set-cookie').split(';')[0] };
        assert.equal((await fetch(`${url}/${saved.id}`, {
            method: 'PUT', headers: otherHeaders, body: JSON.stringify(edited),
        })).status, 200);
        assert.equal(service.getEvents().find(event => event.id === saved.id).created_by, profile.id);
        const appleEndpoint = `${origin}/settings/apple`;
        for (const [path, method] of [
            [appleEndpoint, 'GET'], [appleEndpoint, 'POST'], [appleEndpoint, 'DELETE'],
            [`${appleEndpoint}/sync`, 'POST'],
        ]) {
            assert.equal((await fetch(path, { method, headers: jsonHeaders })).status, 401);
        }
        const credentials = { email: 'test@example.com', password: 'abcd-efgh-ijkl-mnop' };
        assert.equal((await fetch(appleEndpoint, {
            method: 'POST', headers, body: JSON.stringify({ ...credentials, password: 'main-password' }),
        })).status, 400);
        const connected = await fetch(appleEndpoint, {
            method: 'POST', headers, body: JSON.stringify(credentials),
        });
        assert.equal(connected.status, 201);
        assert.equal(connected.headers.get('cache-control'), 'no-store');
        const settings = await connected.json();
        assert.equal(settings.connected, true);
        assert.equal(settings.credentials, undefined);
        assert.equal(settings.password, undefined);
        const encrypted = db.prepare('SELECT credentials FROM apple_connections WHERE profile_id = ?').get(profile.id).credentials;
        assert.equal(encrypted.includes(credentials.password), false);
        assert.equal(readFileSync(join(directory, 'calendar.key')).length, 32);
        assert.equal((await (await fetch(appleEndpoint, { headers: otherHeaders })).json()).connected, false);
        assert.equal((await fetch(`${appleEndpoint}/sync`, {
            method: 'POST', headers, body: JSON.stringify({ selected_calendars: ['another-account'] }),
        })).status, 400);
        assert.equal((await fetch(`${appleEndpoint}/sync`, {
            method: 'POST', headers, body: JSON.stringify({ selected_calendars: null }),
        })).status, 400);
        const importedEvent = {
            ...details, hour: 14, minute: 0, end_date: details.date, end_hour: 15, end_minute: 0,
            description: '', location: '', title: 'Imported family event', all_day: 0,
            external_calendar_id: settings.calendars[0].id, external_event_id: 'family-event',
        };
        state.events = [importedEvent];
        const sync = () => fetch(`${appleEndpoint}/sync`, {
            method: 'POST', headers,
            body: JSON.stringify({ selected_calendars: [settings.calendars[0].id] }),
        });
        assert.equal((await sync()).status, 200);
        const importedId = service.getEvents().find(event => event.source === 'apple').id;
        assert.equal((await sync()).status, 200);
        assert.equal(service.getEvents().length, 4);
        assert.equal((await fetch(`${appleEndpoint}/sync`, {
            method: 'POST', headers, body: '{}',
        })).status, 200);
        assert.equal(service.getEvents().length, 4);
        state.events = [{ ...importedEvent, title: 'Changed in iCloud' }];
        assert.equal((await sync()).status, 200);
        assert.equal(service.getEvents().find(event => event.id === importedId).title, 'Changed in iCloud');
        assert.equal((await fetch(`${url}/${importedId}`, {
            method: 'PUT', headers, body: JSON.stringify(edited),
        })).status, 403);
        assert.equal(service.updateEvent(importedId, edited), 0);
        state.fail = true;
        assert.equal((await sync()).status, 502);
        assert.equal(service.getEvents().find(event => event.id === importedId).title, 'Changed in iCloud');
        assert.match(appleService.getAppleSettings(profile.id).last_error, /Existing events/);
        state.fail = false;
        state.events = [{ ...importedEvent, end_hour: 13 }];
        assert.equal((await sync()).status, 500);
        assert.equal(service.getEvents().length, 4);
        state.events = [];
        assert.equal((await sync()).status, 200);
        assert.equal(service.getEvents().length, 3);
        state.events = [importedEvent];
        assert.equal((await sync()).status, 200);
        await appleService.connectApple(other.id, 'other@example.com', credentials.password);
        await appleService.syncApple(other.id, [settings.calendars[0].id]);
        assert.equal(service.getEvents().length, 5);
        assert.equal((await fetch(appleEndpoint, { method: 'DELETE', headers: otherHeaders })).status, 204);
        assert.equal(service.getEvents().length, 4);
        assert.equal(appleService.getAppleSettings(profile.id).connected, true);
        rmSync(join(directory, 'calendar.key'));
        await assert.rejects(appleService.syncApple(profile.id), /encryption key is missing/);
        assert.equal(existsSync(join(directory, 'calendar.key')), false);
        assert.equal(service.getEvents().length, 4);
        assert.equal((await fetch(appleEndpoint, { method: 'DELETE', headers })).status, 204);
        assert.equal(service.getEvents().length, 3);
        assert.equal(appleService.getAppleSettings(profile.id).connected, false);
        const googleEndpoint = `${origin}/settings/google`;
        for (const [path, method] of [
            [googleEndpoint, 'GET'], [googleEndpoint, 'DELETE'],
            [`${googleEndpoint}/authorize`, 'POST'], [`${googleEndpoint}/sync`, 'POST'],
        ]) {
            assert.equal((await fetch(path, { method, headers: jsonHeaders })).status, 401);
        }
        const authorize = async requestHeaders => {
            const response = await fetch(`${googleEndpoint}/authorize`, { method: 'POST', headers: requestHeaders });
            assert.equal(response.status, 200);
            assert.match(response.headers.get('set-cookie'), /HttpOnly/);
            assert.match(response.headers.get('set-cookie'), /SameSite=Lax/);
            const url = new URL((await response.json()).authorization_url);
            assert.equal(url.searchParams.has('client_secret'), false);
            return { state: url.searchParams.get('state'), cookie: response.headers.get('set-cookie').split(';')[0] };
        };
        const callback = (authorization, query = 'code=test-code', cookie = authorization.cookie) =>
            fetch(`${googleEndpoint}/callback?state=${authorization.state}&${query}`, {
                headers: { Cookie: cookie }, redirect: 'manual',
            });
        const authorization = await authorize(headers);
        assert.equal((await callback(authorization, 'code=test-code', 'google_oauth_state=wrong')).headers.get('location'), '/?google=expired');
        assert.equal(googleState.exchanges, 0);
        assert.equal((await callback(authorization)).headers.get('location'), '/?google=connected');
        assert.equal((await callback(authorization)).headers.get('location'), '/?google=expired');
        assert.equal(googleState.exchanges, 1);
        const denied = await authorize(headers);
        assert.equal((await callback(denied, 'error=access_denied')).headers.get('location'), '/?google=denied');
        assert.equal(googleState.exchanges, 1);
        const googleSettings = await (await fetch(googleEndpoint, { headers })).json();
        assert.equal(googleSettings.connected, true);
        assert.equal(googleSettings.credentials, undefined);
        assert.equal(googleSettings.refresh_token, undefined);
        const googleCredentials = db.prepare('SELECT credentials FROM google_connections WHERE profile_id = ?').get(profile.id).credentials;
        assert.equal(googleCredentials.includes('test-refresh'), false);
        assert.equal((await (await fetch(googleEndpoint, { headers: otherHeaders })).json()).connected, false);
        googleState.events = [{ ...importedEvent, external_calendar_id: 'google-family', title: 'Google family event' }];
        const googleSync = body => fetch(`${googleEndpoint}/sync`, {
            method: 'POST', headers, body: JSON.stringify(body),
        });
        for (const selected of [null, ['not-owned'], Array(21).fill('google-family')]) {
            assert.equal((await googleSync({ selected_calendars: selected })).status, 400);
        }
        assert.equal((await googleSync({ selected_calendars: ['google-family'] })).status, 200);
        assert.equal((await googleSync({})).status, 200);
        assert.equal(service.getEvents().length, 4);
        const key = readFileSync(join(directory, 'calendar.key'));
        rmSync(join(directory, 'calendar.key'));
        await assert.rejects(googleService.syncGoogle(profile.id), /encryption key is missing/);
        assert.equal(existsSync(join(directory, 'calendar.key')), false);
        assert.equal(service.getEvents().length, 4);
        writeFileSync(join(directory, 'calendar.key'), key, { mode: 0o600 });
        await appleService.connectApple(profile.id, credentials.email, credentials.password);
        await appleService.syncApple(profile.id, [settings.calendars[0].id]);
        assert.equal(service.getEvents().length, 5);
        const googleId = service.getEvents().find(event => event.source === 'google').id;
        googleState.events[0].title = 'Updated in Google';
        assert.equal((await googleSync({})).status, 200);
        assert.equal(service.getEvents().find(event => event.id === googleId).title, 'Updated in Google');
        const googleEdit = await fetch(`${url}/${googleId}`, { method: 'PUT', headers, body: JSON.stringify(edited) });
        assert.equal(googleEdit.status, 403);
        assert.match((await googleEdit.json()).message, /Google Calendar/);
        googleState.fail = true;
        assert.equal((await googleSync({})).status, 502);
        assert.equal(service.getEvents().length, 5);
        assert.match(googleService.getGoogleSettings(profile.id).last_error, /Existing events/);
        googleState.fail = false;
        let resumeImport;
        googleState.pause = new Promise(resolve => { resumeImport = resolve; });
        const pendingImport = googleService.syncGoogle(profile.id);
        await new Promise(resolve => setImmediate(resolve));
        await assert.rejects(googleService.disconnectGoogle(profile.id), error => error.status === 409);
        resumeImport();
        await pendingImport;
        googleState.pause = undefined;
        const failedConnect = await authorize(headers);
        assert.equal((await callback(failedConnect, 'code=bad-code')).headers.get('location'), '/?google=error');
        assert.equal(service.getEvents().length, 5);
        await googleService.connectGoogle(other.id, 'test-code', 'test-verifier');
        await googleService.syncGoogle(other.id, ['google-family']);
        assert.equal(service.getEvents().length, 6);
        const cancelledByDisconnect = await authorize(otherHeaders);
        assert.equal((await fetch(googleEndpoint, { method: 'DELETE', headers: otherHeaders })).status, 204);
        assert.equal((await callback(cancelledByDisconnect)).headers.get('location'), '/?google=expired');
        assert.equal(service.getEvents().length, 5);
        googleState.events = [];
        assert.equal((await googleSync({})).status, 200);
        assert.equal(service.getEvents().length, 4);
        googleState.events = [{ ...importedEvent, external_calendar_id: 'google-family' }];
        assert.equal((await googleSync({})).status, 200);
        assert.equal((await googleSync({ selected_calendars: [] })).status, 200);
        assert.equal(service.getEvents().length, 4);
        assert.equal((await fetch(googleEndpoint, { method: 'DELETE', headers })).status, 204);
        assert.equal(appleService.getAppleSettings(profile.id).connected, true);
        await appleService.disconnectApple(profile.id);
        assert.equal(service.getEvents().length, 3);
        const cancelledByLogout = await authorize(otherHeaders);
        assert.equal((await fetch(`${origin}/session`, { method: 'DELETE', headers: otherHeaders })).status, 204);
        assert.equal((await callback(cancelledByLogout)).headers.get('location'), '/?google=expired');
        assert.equal((await fetch(`${url}/${saved.id}`, {
            method: 'PUT', headers: otherHeaders, body: JSON.stringify(edited),
        })).status, 401);
        for (let attempt = 0; attempt < 5; attempt++) {
            assert.equal((await fetch(`${origin}/session`, {
                method: 'POST', headers: jsonHeaders, body: JSON.stringify({ profile_id: other.id, pin: '111111' }),
            })).status, 401);
        }
        assert.equal((await fetch(`${origin}/session`, {
            method: 'POST', headers: jsonHeaders, body: JSON.stringify({ profile_id: other.id, pin: '222222' }),
        })).status, 429);
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        server = undefined;
        db.close();
        db = undefined;

        const secondSource = `${source}\n// Verify startup migration is repeatable.\n`;
        ({ db } = await import(`data:text/javascript;base64,${Buffer.from(secondSource).toString('base64')}`));
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM calendar').get().count, 3);
    } finally {
        if (server) {
            await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        db?.close();
        rmSync(directory, { recursive: true, force: true });
    }
});
