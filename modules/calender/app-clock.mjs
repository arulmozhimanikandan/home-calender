import { dateMinutes } from './event-time.mjs';

let manual = null;

function appNow() {
    return manual ? new Date(manual.time + performance.now() - manual.started) : new Date();
}

function setAppClock(date, time) {
    dateMinutes(date);
    if (!/^\d{2}:\d{2}$/.test(time)) throw new Error('Enter a valid time.');
    const [hour, minute] = time.split(':').map(Number);
    if (hour > 23 || minute > 59) throw new Error('Enter a valid time.');
    const value = new Date(`${date}T${time}:00`);
    if (!Number.isFinite(value.getTime()) || value.getHours() !== hour || value.getMinutes() !== minute) {
        throw new Error('That local time does not exist in the device time zone.');
    }
    manual = { time: value.getTime(), started: performance.now() };
}

function useDeviceClock() {
    manual = null;
}

function isManualClock() {
    return manual !== null;
}

export { appNow, setAppClock, useDeviceClock, isManualClock };
