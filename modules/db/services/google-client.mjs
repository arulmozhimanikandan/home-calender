import { createHash, randomBytes } from 'node:crypto';
import { dateMinutes, timeMinutes, eventRange } from '../../calender/event-time.mjs';

const calendarScope = 'https://www.googleapis.com/auth/calendar.readonly';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const calendarEndpoint = 'https://www.googleapis.com/calendar/v3/';

class GoogleError extends Error {
    constructor(message, status = 502, cause) {
        super(message, { cause });
        this.name = 'GoogleError';
        this.status = status;
    }
}

function googleConfiguration() {
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
        throw new GoogleError('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server first.', 503);
    }
    let redirect;
    try {
        redirect = new URL(process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3000/settings/google/callback');
    } catch (error) {
        throw new GoogleError('GOOGLE_REDIRECT_URI is not a valid URL.', 503, error);
    }
    if (redirect.username || redirect.password || redirect.search || redirect.hash ||
        redirect.pathname !== '/settings/google/callback' ||
        !(redirect.protocol === 'https:' ||
            (redirect.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname)))) {
        throw new GoogleError('GOOGLE_REDIRECT_URI must use HTTPS or localhost and end with /settings/google/callback.', 503);
    }
    return { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET, redirectUri: redirect.href };
}

function createGoogleAuthorization() {
    const configuration = googleConfiguration();
    const state = randomBytes(32).toString('hex');
    const verifier = randomBytes(32).toString('base64url');
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
        client_id: configuration.clientId, redirect_uri: configuration.redirectUri,
        response_type: 'code', scope: calendarScope, access_type: 'offline',
        prompt: 'consent select_account', state, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }).toString();
    return { url: url.href, state, verifier };
}

async function requestJSON(url, options) {
    try {
        const response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000), redirect: 'error' });
        if (!response.ok) {
            throw new GoogleError(response.status === 401 || url === tokenEndpoint
                ? 'Google access failed. Reconnect your Google account.'
                : 'Google rejected the calendar request. Check API access and permissions.');
        }
        const text = await response.text();
        if (text.length > 10000000) throw new GoogleError('Google returned too much calendar data.');
        const result = JSON.parse(text);
        if (!result || typeof result !== 'object' || Array.isArray(result)) {
            throw new GoogleError('Google returned unreadable data.');
        }
        return result;
    } catch (error) {
        if (error instanceof GoogleError) throw error;
        throw new GoogleError('Could not contact Google. Existing imported events have been kept.', 502, error);
    }
}

async function tokenRequest(parameters) {
    const configuration = googleConfiguration();
    const result = await requestJSON(tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            client_id: configuration.clientId, client_secret: configuration.clientSecret, ...parameters,
        }).toString(),
    });
    if (typeof result.access_token !== 'string' || !result.access_token ||
        (typeof result.scope === 'string' && !result.scope.split(' ').includes(calendarScope))) {
        throw new GoogleError('Google did not grant read-only calendar access. Reconnect and allow calendar access.');
    }
    return result;
}

async function exchangeGoogleCode(code, verifier) {
    const result = await tokenRequest({
        grant_type: 'authorization_code', code, code_verifier: verifier,
        redirect_uri: googleConfiguration().redirectUri,
    });
    if (typeof result.refresh_token !== 'string' || !result.refresh_token) {
        throw new GoogleError('Google did not grant offline access. Reconnect and approve the consent screen.');
    }
    return result;
}

async function refreshGoogleAccess(refreshToken) {
    return tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
}

async function listPages(path, accessToken, kind, parameters) {
    const items = [];
    const seen = new Set();
    let pageToken;
    do {
        const url = new URL(path, calendarEndpoint);
        url.search = new URLSearchParams({ ...parameters, ...(pageToken ? { pageToken } : {}) }).toString();
        const result = await requestJSON(url.href, { headers: { Authorization: `Bearer ${accessToken}` } });
        if (result.kind !== kind || (result.items !== undefined && !Array.isArray(result.items))) {
            throw new GoogleError('Google returned unreadable calendar data.');
        }
        items.push(...(result.items || []));
        if (items.length > 10000) throw new GoogleError('Too many Google calendars or events in the import window.', 400);
        pageToken = result.nextPageToken;
        if (pageToken !== undefined && (typeof pageToken !== 'string' || !pageToken || seen.has(pageToken) || seen.size >= 100)) {
            throw new GoogleError('Google returned invalid calendar pagination.');
        }
        if (pageToken) seen.add(pageToken);
    } while (pageToken);
    return items;
}

async function listGoogleCalendars(accessToken) {
    const calendars = await listPages('users/me/calendarList', accessToken, 'calendar#calendarList', {
        maxResults: '250', showDeleted: 'false', showHidden: 'true',
    });
    return calendars.filter(calendar => !calendar.deleted && calendar.accessRole !== 'freeBusyReader').map(calendar => {
        if (typeof calendar.id !== 'string' || !calendar.id) throw new GoogleError('A Google calendar is missing its identifier.');
        return { id: calendar.id, name: calendar.summaryOverride || calendar.summary || 'Google calendar' };
    });
}

function eventParts(value) {
    if (typeof value?.date === 'string' && value.dateTime === undefined) {
        dateMinutes(value.date);
        return { date: value.date, hour: 0, minute: 0, allDay: true };
    }
    if (typeof value?.dateTime !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value.dateTime)) {
        throw new GoogleError('A Google event has an invalid date or time.');
    }
    timeMinutes(value.dateTime.slice(0, 10), value.dateTime.slice(11, 13), value.dateTime.slice(14, 16));
    const date = new Date(value.dateTime);
    if (!Number.isFinite(date.getTime())) throw new GoogleError('A Google event has an invalid date or time.');
    return {
        date: [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-'),
        hour: date.getHours(), minute: date.getMinutes(), allDay: false,
    };
}

function normalizeGoogleEvent(event, calendarId) {
    if (!event || typeof event !== 'object') throw new GoogleError('Google returned an unreadable event.');
    if (event.status === 'cancelled') return null;
    if (typeof event.id !== 'string' || !event.id) throw new GoogleError('A Google event is missing its identifier.');
    for (const field of ['summary', 'description', 'location']) {
        if (event[field] !== undefined && typeof event[field] !== 'string') throw new GoogleError('Google returned invalid event details.');
    }
    const start = eventParts(event.start);
    const end = eventParts(event.end);
    if (start.allDay !== end.allDay) throw new GoogleError('A Google event has inconsistent start and end times.');
    const result = {
        title: event.summary || 'Untitled event', description: event.description || '', location: event.location || '',
        date: start.date, hour: start.hour, minute: start.minute,
        end_date: end.date, end_hour: end.hour, end_minute: end.minute,
        external_calendar_id: calendarId, external_event_id: event.id, all_day: Number(start.allDay),
    };
    eventRange(result);
    return result;
}

async function readGoogleEvents(accessToken, calendarId, from, to) {
    const items = await listPages(`calendars/${encodeURIComponent(calendarId)}/events`, accessToken, 'calendar#events', {
        maxResults: '2500', singleEvents: 'true', showDeleted: 'false', orderBy: 'startTime',
        timeMin: from.toISOString(), timeMax: to.toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    return items.map(event => normalizeGoogleEvent(event, calendarId)).filter(event => event !== null);
}

export {
    GoogleError, googleConfiguration, createGoogleAuthorization, exchangeGoogleCode,
    refreshGoogleAccess, listGoogleCalendars, readGoogleEvents, normalizeGoogleEvent,
};
