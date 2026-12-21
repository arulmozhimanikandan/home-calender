import { appNow, setAppClock, useDeviceClock, isManualClock } from './calender/app-clock.mjs';
import { dateId } from './calender/calendar-dates.mjs';
import { formatTime } from './calender/event-time.mjs';

const dialog = document.querySelector('#offline-clock');
const form = document.querySelector('#offline-clock-form');
const status = document.querySelector('#connection-status');
let connection = 'Checking internet';
let checking = false;
let confirmStartup;

function renderStatus() {
    const now = appNow();
    status.textContent = `${connection} - ${dateId(now)} ${formatTime(now.getHours(), now.getMinutes())}${isManualClock() ? ' (app clock)' : ''}`;
}

function openClock(required = false) {
    form.elements.date.value = dateId(appNow());
    form.elements.time.value = formatTime(appNow().getHours(), appNow().getMinutes());
    document.querySelector('#offline-clock-cancel').hidden = required;
    document.querySelector('#offline-clock-device').hidden = required;
    document.querySelector('#offline-clock-error').hidden = true;
    if (!dialog.open) dialog.showModal();
}

function finishClock() {
    dialog.close();
    renderStatus();
    document.dispatchEvent(new Event('appclockchange'));
    if (confirmStartup) {
        const resolve = confirmStartup;
        confirmStartup = null;
        resolve();
    }
}

form.addEventListener('submit', event => {
    event.preventDefault();
    try {
        setAppClock(form.elements.date.value, form.elements.time.value);
        finishClock();
    } catch (error) {
        const message = document.querySelector('#offline-clock-error');
        message.textContent = error.message;
        message.hidden = false;
    }
});
dialog.addEventListener('cancel', event => {
    if (confirmStartup) event.preventDefault();
});
document.querySelector('#offline-clock-cancel').addEventListener('click', () => dialog.close());
document.querySelector('#offline-clock-device').addEventListener('click', () => {
    useDeviceClock();
    finishClock();
});
document.querySelector('#clock-open').addEventListener('click', () => openClock());

async function checkConnection() {
    if (checking) return null;
    checking = true;
    try {
        const response = await fetch('/connectivity', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
        if (!response.ok) throw new Error(`Connection check failed (${response.status}).`);
        const result = await response.json();
        if (typeof result.online !== 'boolean') throw new Error('Invalid connection status.');
        connection = result.online ? 'Online' : 'Offline - local calendar available';
        return result.online;
    } catch (error) {
        console.error('Connection status:', error);
        connection = 'Cannot reach local server - check it is running';
        return null;
    } finally {
        checking = false;
        renderStatus();
    }
}

async function initializeOffline() {
    const online = await checkConnection();
    if (online === false) {
        await new Promise(resolve => {
            confirmStartup = resolve;
            openClock(true);
        });
    }
    setInterval(() => { checkConnection(); }, 60000);
    setInterval(renderStatus, 1000);
    window.addEventListener('online', checkConnection);
    window.addEventListener('offline', checkConnection);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) checkConnection();
    });
}

export { initializeOffline };
