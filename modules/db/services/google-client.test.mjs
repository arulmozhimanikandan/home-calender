import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
    createGoogleAuthorization, exchangeGoogleCode, refreshGoogleAccess,
    listGoogleCalendars, readGoogleEvents, normalizeGoogleEvent,
} from './google-client.mjs';

function configure() {
    process.env.GOOGLE_CLIENT_ID = 'test-client';
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    process.env.GOOGLE_REDIRECT_URI = 'http://localhost:3000/settings/google/callback';
}

function json(value, status = 200) {
    return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}

test('Google authorization requests read-only offline access with unique state and PKCE', () => {
    configure();
    const authorization = createGoogleAuthorization();
    const url = new URL(authorization.url);
    assert.equal(url.origin, 'https://accounts.google.com');
    assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/calendar.readonly');
    assert.equal(url.searchParams.get('access_type'), 'offline');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(authorization.verifier).digest('base64url'));
    assert.notEqual(authorization.state, createGoogleAuthorization().state);
    assert.equal(url.searchParams.has('client_secret'), false);
    process.env.GOOGLE_REDIRECT_URI = 'http://example.com/settings/google/callback';
    assert.throws(createGoogleAuthorization, /HTTPS or localhost/);
    configure();
});

test('Google event pages include expanded instances, exclusions and moved event IDs', async t => {
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (input, options) => {
        const url = new URL(input);
        requests.push(url);
        assert.equal(options.headers.Authorization, 'Bearer test-access');
        assert.equal(options.redirect, 'error');
        return url.searchParams.has('pageToken') ? json({
            kind: 'calendar#events',
            items: [
                { id: 'series_20261220', summary: 'Moved event', originalStartTime: { dateTime: '2026-12-20T08:00:00Z' },
                    start: { dateTime: '2026-12-20T10:00:00Z' }, end: { dateTime: '2026-12-20T11:00:00Z' } },
                { id: 'cancelled-instance', status: 'cancelled' },
            ],
        }) : json({ kind: 'calendar#events', nextPageToken: 'second-page' });
    });
    const events = await readGoogleEvents('test-access', 'calendar@example.com', new Date('2026-12-19T00:00:00Z'), new Date('2026-12-25T00:00:00Z'));
    assert.equal(requests.length, 2);
    assert.equal(requests[0].searchParams.get('singleEvents'), 'true');
    assert.equal(requests[0].searchParams.get('showDeleted'), 'false');
    assert.equal(requests[0].searchParams.get('timeMin'), '2026-12-19T00:00:00.000Z');
    assert.equal(requests[1].searchParams.get('pageToken'), 'second-page');
    assert.equal(events.length, 1);
    assert.equal(events[0].external_event_id, 'series_20261220');
    assert.equal(events[0].hour, new Date('2026-12-20T10:00:00Z').getHours());
});

test('Google imports preserve all-day dates and reject malformed or invalid events', () => {
    const event = { id: 'family-day', summary: 'Family day', start: { date: '2026-12-20' }, end: { date: '2026-12-21' } };
    const imported = normalizeGoogleEvent(event, 'family');
    assert.equal(imported.date, '2026-12-20');
    assert.equal(imported.end_date, '2026-12-21');
    assert.equal(imported.all_day, 1);
    for (const changes of [
        { id: undefined }, { start: { date: '2026-02-30' } }, { end: { date: '2026-12-19' } },
        { summary: {} }, { end: { dateTime: '2026-12-21T09:00:00Z' } },
        { start: { dateTime: 'not-a-date' } },
        { start: { dateTime: '2026-12-20T24:00:00Z' }, end: { dateTime: '2026-12-21T01:00:00Z' } },
    ]) assert.throws(() => normalizeGoogleEvent({ ...event, ...changes }, 'family'));
});

test('Google rejects malformed responses and repeated page tokens rather than clearing imports', async t => {
    t.mock.method(globalThis, 'fetch', async () => json({}));
    await assert.rejects(listGoogleCalendars('test-access'), /unreadable calendar data/);
    t.mock.method(globalThis, 'fetch', async () => json({ kind: 'calendar#calendarList', items: [], nextPageToken: 'repeat' }));
    await assert.rejects(listGoogleCalendars('test-access'), /invalid calendar pagination/);
});

test('Google code exchange and refresh never expose tokens or silently accept missing offline access', async t => {
    configure();
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, 'https://oauth2.googleapis.com/token');
        requests.push(new URLSearchParams(options.body));
        return json({ access_token: 'test-access', refresh_token: 'test-refresh', scope: 'https://www.googleapis.com/auth/calendar.readonly' });
    });
    await exchangeGoogleCode('test-code', 'test-verifier');
    await refreshGoogleAccess('test-refresh');
    assert.equal(requests[0].get('code_verifier'), 'test-verifier');
    assert.equal(requests[0].get('redirect_uri'), process.env.GOOGLE_REDIRECT_URI);
    assert.equal(requests[1].get('grant_type'), 'refresh_token');
    assert.equal(requests[1].get('refresh_token'), 'test-refresh');
    t.mock.method(globalThis, 'fetch', async () => json({ access_token: 'test-access' }));
    await assert.rejects(exchangeGoogleCode('test-code', 'test-verifier'), /offline access/);
    t.mock.method(globalThis, 'fetch', async () => json({}, 401));
    await assert.rejects(refreshGoogleAccess('test-refresh'), error => error.status === 502 && /Reconnect/.test(error.message));
});
