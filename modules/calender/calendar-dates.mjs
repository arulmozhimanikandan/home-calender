function dateId(date) {
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function weekDates(anchor) {
    const start = new Date(anchor);
    start.setHours(12, 0, 0, 0);
    start.setDate(start.getDate() - start.getDay());
    return Array.from({ length: 7 }, (_, index) => {
        const date = new Date(start);
        date.setDate(start.getDate() + index);
        return date;
    });
}

function monthDates(anchor) {
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1, 12);
    const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0, 12);
    const start = weekDates(first)[0];
    const end = weekDates(last)[6];
    const dates = [];
    for (const date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) {
        dates.push(new Date(date));
    }
    return dates;
}

function shiftDate(anchor, view, direction) {
    if (view === 'month') return new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1, 12);
    const date = new Date(anchor);
    date.setDate(date.getDate() + direction * 7);
    return date;
}

export { dateId, weekDates, monthDates, shiftDate };
