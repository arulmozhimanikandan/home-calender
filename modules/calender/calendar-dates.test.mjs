import test from 'node:test';
import assert from 'node:assert/strict';
import { dateId, monthDates, weekDates, shiftDate } from './calendar-dates.mjs';

test('month grids include complete Sunday-first weeks across month boundaries', () => {
    for (const [year, month, count, first, last] of [
        [2026, 1, 28, '2026-02-01', '2026-02-28'],
        [2026, 7, 42, '2026-07-26', '2026-09-05'],
        [2024, 1, 35, '2024-01-28', '2024-03-02'],
        [2026, 11, 35, '2026-11-29', '2027-01-02'],
    ]) {
        const dates = monthDates(new Date(year, month, 15, 12));
        assert.equal(dates.length, count);
        assert.equal(dateId(dates[0]), first);
        assert.equal(dateId(dates.at(-1)), last);
        assert.equal(dates[0].getDay(), 0);
        assert.equal(dates.at(-1).getDay(), 6);
        assert.equal(new Set(dates.map(dateId)).size, count);
    }
});

test('month navigation does not skip February from the 31st and handles year rollover', () => {
    const anchor = new Date(2026, 0, 31, 12);
    assert.equal(dateId(shiftDate(anchor, 'month', 1)), '2026-02-01');
    assert.equal(dateId(shiftDate(anchor, 'month', -1)), '2025-12-01');
    assert.equal(dateId(anchor), '2026-01-31');
});

test('week navigation and Sunday starts preserve local dates across DST and year boundaries', () => {
    assert.deepEqual(weekDates(new Date(2027, 0, 1, 12)).map(dateId), [
        '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30',
        '2026-12-31', '2027-01-01', '2027-01-02',
    ]);
    assert.equal(dateId(shiftDate(new Date(2026, 2, 7, 12), 'week', 1)), '2026-03-14');
});
