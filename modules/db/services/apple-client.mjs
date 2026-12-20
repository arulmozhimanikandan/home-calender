import { createDAVClient } from 'tsdav';
import ical from 'node-ical';

class AppleError extends Error {
    constructor(message, status = 502, cause) {
        super(message, { cause });
        this.name = 'AppleError';
        this.status = status;
    }
}

function validateAppleUrl(value) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password ||
        (url.port && url.port !== '443') ||
        !(url.hostname === 'caldav.icloud.com' || /^p\d+-caldav\.icloud\.com$/.test(url.hostname))) {
        throw new AppleError('iCloud returned an unsupported calendar address.');
    }
    return url;
}

async function appleFetch(input, options = {}) {
    let url = validateAppleUrl(typeof input === 'string' || input instanceof URL ? input : input.url);
    const signal = options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(20000)])
        : AbortSignal.timeout(20000);
    for (let redirects = 0; redirects < 5; redirects++) {
        const response = await fetch(url, { ...options, signal, redirect: 'manual' });
        if (![301, 302, 303, 307, 308].includes(response.status)) {
            if (!response.ok) throw new AppleError('iCloud rejected the request. Check the connection credentials.');
            return response;
        }
        const location = response.headers.get('location');
        if (!location) throw new AppleError('iCloud returned a redirect without an address.');
        url = validateAppleUrl(new URL(location, url));
    }
    throw new AppleError('Too many iCloud redirects.');
}

async function connectICloud(email, password) {
    try {
        const client = await createDAVClient({
            serverUrl: 'https://caldav.icloud.com',
            credentials: { username: email, password },
            authMethod: 'Basic',
            defaultAccountType: 'caldav',
            fetch: appleFetch,
        });
        const calendars = await client.fetchCalendars();
        for (const calendar of calendars) validateAppleUrl(calendar.url);
        return { client, calendars };
    } catch (error) {
        throw new AppleError('Could not connect to iCloud. Check the app-specific password and network.', 502, error);
    }
}

function text(value) {
    return typeof value === 'string' ? value : typeof value?.val === 'string' ? value.val : '';
}

function localParts(date, allDay) {
    // node-ical expands all-day instances to local midnight.
    return {
        date: [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-'),
        hour: allDay ? 0 : date.getHours(), minute: allDay ? 0 : date.getMinutes(),
    };
}

async function parseCalendarObjects(objects, calendarId, from, to) {
    const events = new Map();
    for (const object of objects) {
        if (typeof object.data !== 'string' || object.data.length > 2000000) {
            throw new AppleError('iCloud returned an unreadable or excessively large event.');
        }
        if (!/^BEGIN:VCALENDAR\r?$/m.test(object.data) || !/^END:VCALENDAR\r?$/m.test(object.data)) {
            throw new AppleError('iCloud returned invalid calendar data.');
        }
        const parsed = await ical.async.parseICS(object.data);
        for (const component of Object.values(parsed)) {
            if (component.type !== 'VEVENT' || component.status === 'CANCELLED') continue;
            if (!component.uid) throw new AppleError('An iCloud event is missing its identifier.');
            if (!(component.start instanceof Date) || !Number.isFinite(component.start.getTime())) {
                throw new AppleError('An iCloud event has an invalid start time.');
            }
            const instances = ical.expandRecurringEvent(component, {
                from, to, expandOngoing: true, maxIterations: 10000,
            });
            for (const instance of instances) {
                if (!Number.isFinite(instance.start.getTime()) || !Number.isFinite(instance.end.getTime()) ||
                    instance.end <= instance.start) {
                    throw new AppleError('An iCloud event has an invalid duration.');
                }
                if (instance.event.status === 'CANCELLED' || instance.start >= to || instance.end <= from) continue;
                const start = localParts(instance.start, instance.isFullDay);
                const end = localParts(instance.end, instance.isFullDay);
                const original = instance.event.recurrenceid;
                const occurrenceDate = instance.isFullDay
                    ? (original ? original.toISOString().slice(0, 10) : start.date)
                    : (original || instance.start).toISOString();
                const occurrence = instance.isRecurring || instance.isOverride ? `#${occurrenceDate}` : '';
                const id = `${component.uid}${occurrence}`;
                events.set(id, {
                    title: text(instance.summary) || 'Untitled event',
                    description: text(instance.event.description),
                    location: text(instance.event.location),
                    date: start.date, hour: start.hour, minute: start.minute,
                    end_date: end.date, end_hour: end.hour, end_minute: end.minute,
                    external_calendar_id: calendarId, external_event_id: id,
                    all_day: Number(instance.isFullDay),
                });
                if (events.size > 5000) throw new AppleError('Too many iCloud events in the import window.');
            }
        }
    }
    return [...events.values()];
}

async function readCalendarEvents(client, calendar, from, to) {
    try {
        validateAppleUrl(calendar.url);
        const objects = await client.fetchCalendarObjects({
            calendar, timeRange: { start: from.toISOString(), end: to.toISOString() },
        });
        return await parseCalendarObjects(objects, calendar.url, from, to);
    } catch (error) {
        throw new AppleError('Could not read iCloud events. Existing imported events have been kept.', 502, error);
    }
}

export { AppleError, connectICloud, readCalendarEvents, parseCalendarObjects, validateAppleUrl };
