import test from 'node:test';
import assert from 'node:assert/strict';
import { appNow, setAppClock, useDeviceClock, isManualClock } from './app-clock.mjs';
import { dateId } from './calendar-dates.mjs';
import { getMorningEvent } from './morning-alert.mjs';

test('manual clock advances across midnight independently of the OS clock and can be reset', t => {
    let elapsed = 500;
    t.mock.method(performance, 'now', () => elapsed);
    t.after(useDeviceClock);
    setAppClock('2027-01-31', '23:59');
    assert.equal(isManualClock(), true);
    assert.equal(dateId(appNow()), '2027-01-31');
    elapsed += 61000;
    assert.equal(dateId(appNow()), '2027-02-01');
    assert.equal(appNow().getHours(), 0);
    assert.equal(appNow().getSeconds(), 1);
    useDeviceClock();
    assert.equal(isManualClock(), false);
    assert.ok(Math.abs(appNow().getTime() - Date.now()) < 100);
});

test('invalid clock input reports an error without replacing the working app clock', t => {
    t.after(useDeviceClock);
    setAppClock('2026-12-21', '06:59');
    for (const [date, time] of [['2026-02-30', '12:00'], ['2026-12-21', '24:00'], ['2026-12-21', '07:60'], ['bad', '07:00']]) {
        assert.throws(() => setAppClock(date, time));
    }
    assert.equal(dateId(appNow()), '2026-12-21');
    assert.equal(appNow().getHours(), 6);
});

test('morning event eligibility follows the corrected offline clock at 07:00', t => {
    let elapsed = 0;
    t.mock.method(performance, 'now', () => elapsed);
    t.after(useDeviceClock);
    const event = { date: '2027-02-01', hour: 9, minute: 0 };
    setAppClock('2027-02-01', '06:59');
    assert.equal(getMorningEvent([event], appNow()), null);
    elapsed += 60000;
    assert.equal(getMorningEvent([event], appNow()), event);
});
