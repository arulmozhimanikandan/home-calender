function dateMinutes(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new Error('Enter a valid date.');
    }
    const timestamp = Date.parse(`${date}T00:00:00Z`);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
        throw new Error('Enter a valid date.');
    }
    return timestamp / 60000;
}

function timeMinutes(date, hour, minute) {
    if ((typeof hour !== 'number' && typeof hour !== 'string') ||
        (typeof minute !== 'number' && typeof minute !== 'string') ||
        String(hour).trim() === '' || String(minute).trim() === '') {
        throw new Error('Enter an hour and minute.');
    }
    const hours = Number(hour);
    const minutes = Number(minute);
    if (!Number.isInteger(hours) || hours < 0 || hours > 23 ||
        !Number.isInteger(minutes) || minutes < 0 || minutes > 59) {
        throw new Error('Hours must be 0-23 and minutes must be 0-59.');
    }
    return dateMinutes(date) + hours * 60 + minutes;
}

function eventRange(event) {
    const start = timeMinutes(event.date, event.hour, event.minute);
    const end = timeMinutes(event.end_date, event.end_hour, event.end_minute);
    if (end <= start) {
        throw new Error('The end must be after the start.');
    }
    return { start, end };
}

function displayEventRange(event) {
    const legacy = event.end_date == null && event.end_hour == null && event.end_minute == null;
    if (legacy) {
        const start = timeMinutes(event.date, event.hour, event.minute);
        return { start, end: start + 1, legacy };
    }
    return { ...eventRange(event), legacy };
}

function formatTime(hour, minute) {
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export { dateMinutes, timeMinutes, eventRange, displayEventRange, formatTime };
