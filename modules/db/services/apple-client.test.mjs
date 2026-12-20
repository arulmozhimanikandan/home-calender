import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCalendarObjects, validateAppleUrl, connectICloud } from './apple-client.mjs';

function calendar(lines) {
    return [{ data: ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR'].join('\r\n') }];
}

test('iCloud requests allow only HTTPS calendar hosts', () => {
    assert.equal(validateAppleUrl('https://p01-caldav.icloud.com/test/').hostname, 'p01-caldav.icloud.com');
    for (const url of [
        'http://caldav.icloud.com/', 'https://example.com/', 'https://caldav.icloud.com.example.com/',
        'https://localhost/', 'https://user:password@caldav.icloud.com/', 'https://caldav.icloud.com:1234/',
    ]) {
        assert.throws(() => validateAppleUrl(url));
    }
});

test('recurring imports apply exclusions, overrides and cancellations', async () => {
    const objects = calendar([
        'BEGIN:VEVENT', 'UID:family-series', 'SUMMARY:Family time',
        'DTSTART:20261220T090000Z', 'DTEND:20261220T100000Z',
        'RRULE:FREQ=DAILY;COUNT=5', 'EXDATE:20261221T090000Z', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:family-series', 'RECURRENCE-ID:20261222T090000Z',
        'SUMMARY:Moved family time', 'DTSTART:20261222T110000Z', 'DTEND:20261222T120000Z', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:family-series', 'RECURRENCE-ID:20261223T090000Z',
        'SUMMARY:Cancelled occurrence', 'STATUS:CANCELLED',
        'DTSTART:20261223T090000Z', 'DTEND:20261223T100000Z', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:cancelled', 'SUMMARY:Cancelled', 'STATUS:CANCELLED',
        'DTSTART:20261220T090000Z', 'DTEND:20261220T100000Z', 'END:VEVENT',
    ]);
    const events = await parseCalendarObjects(objects, 'family', new Date('2026-12-19T00:00:00Z'), new Date('2026-12-25T00:00:00Z'));
    assert.equal(events.length, 3);
    assert.equal(new Set(events.map(event => event.external_event_id)).size, 3);
    assert.equal(events.find(event => event.title === 'Moved family time').external_event_id,
        'family-series#2026-12-22T09:00:00.000Z');
    assert.equal(events.some(event => event.title.startsWith('Cancelled')), false);
});

test('all-day and overnight imports retain their dates and end times', async () => {
    const objects = calendar([
        'BEGIN:VEVENT', 'UID:all-day', 'SUMMARY:Family day',
        'DTSTART;VALUE=DATE:20261220', 'DTEND;VALUE=DATE:20261221', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:overnight', 'SUMMARY:Overnight',
        'DTSTART:20261220T233000Z', 'DTEND:20261221T013000Z', 'END:VEVENT',
    ]);
    const events = await parseCalendarObjects(objects, 'family', new Date('2026-12-19T00:00:00Z'), new Date('2026-12-25T00:00:00Z'));
    const allDay = events.find(event => event.external_event_id === 'all-day');
    assert.equal(allDay.date, '2026-12-20');
    assert.equal(allDay.end_date, '2026-12-21');
    assert.equal(allDay.all_day, 1);
    assert.equal(allDay.hour, 0);
    const overnight = events.find(event => event.external_event_id === 'overnight');
    const expected = new Date('2026-12-20T23:30:00Z');
    assert.equal(overnight.hour, expected.getHours());
    assert.equal(overnight.minute, expected.getMinutes());
});

test('iCloud authentication failures are surfaced without a real network request', async t => {
    let requests = 0;
    t.mock.method(globalThis, 'fetch', async () => {
        requests++;
        return new Response('', { status: 401 });
    });
    await assert.rejects(connectICloud('test@example.com', 'abcd-efgh-ijkl-mnop'), /Could not connect to iCloud/);
    assert.ok(requests > 0);
});

test('recurring all-day identities and timed time zones remain correct', async () => {
    const objects = calendar([
        'BEGIN:VEVENT', 'UID:daily', 'SUMMARY:Family days',
        'DTSTART;VALUE=DATE:20261220', 'DTEND;VALUE=DATE:20261221',
        'RRULE:FREQ=DAILY;COUNT=2', 'END:VEVENT',
        'BEGIN:VEVENT', 'UID:paris', 'SUMMARY:Paris time',
        'DTSTART;TZID=Europe/Paris:20261220T090000',
        'DTEND;TZID=Europe/Paris:20261220T100000', 'END:VEVENT',
    ]);
    const events = await parseCalendarObjects(objects, 'family', new Date('2026-12-19T00:00:00Z'), new Date('2026-12-25T00:00:00Z'));
    assert.deepEqual(events.filter(event => event.all_day).map(event => event.external_event_id),
        ['daily#2026-12-20', 'daily#2026-12-21']);
    const paris = events.find(event => event.external_event_id === 'paris');
    assert.equal(paris.hour, new Date('2026-12-20T08:00:00Z').getHours());
});

test('malformed imports fail instead of looking like an empty calendar', async () => {
    const from = new Date('2026-12-19T00:00:00Z');
    const to = new Date('2026-12-25T00:00:00Z');
    await assert.rejects(parseCalendarObjects([{ data: '<html>Unavailable</html>' }], 'family', from, to), /invalid calendar data/);
    const objects = calendar([
        'BEGIN:VEVENT', 'UID:invalid-duration', 'SUMMARY:Invalid',
        'DTSTART:20261220T090000Z', 'DTEND:20261220T080000Z', 'END:VEVENT',
    ]);
    await assert.rejects(parseCalendarObjects(objects, 'family', from, to), /invalid duration/);
});
