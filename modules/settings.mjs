import { getCurrentProfile, showProfilePanel, requestSignIn } from './profiles.mjs';
import { initializeUpdates } from './updates.mjs';

const panel = document.querySelector('#settings-panel');
const connectForm = document.querySelector('#apple-connect');
const selectionForm = document.querySelector('#apple-selection');
const password = document.querySelector('#apple-password');
let busy = false;
let googleResult = new URLSearchParams(window.location.search).get('google');
const updates = initializeUpdates({ request, operate, panel });

async function request(path, options) {
    const response = await fetch(path, options);
    if (!response.ok) {
        if (response.status === 401) requestSignIn();
        const message = response.headers.get('content-type')?.includes('application/json')
            ? (await response.json()).message : `Settings request failed (${response.status}).`;
        const error = new Error(message);
        error.status = response.status;
        throw error;
    }
    return response.status === 204 ? null : response.json();
}

function render(settings) {
    connectForm.hidden = settings.connected;
    document.querySelector('#apple-connected').hidden = !settings.connected;
    document.querySelector('#apple-email').value = settings.email || '';
    const status = document.querySelector('#apple-status');
    status.textContent = settings.connected
        ? `Connected: ${settings.email}. ${settings.last_synced ? `Last import: ${new Date(settings.last_synced).toLocaleString()}.` : 'No events imported yet.'} Times use ${settings.display_time_zone || 'the Pi time zone'}.`
        : 'Connect your private iCloud calendars to this profile.';
    if (settings.last_error) status.textContent += ` ${settings.last_error}`;
    renderCalendars('#apple-calendars', settings, 'iCloud');
}

function renderCalendars(selector, settings, provider) {
    const list = document.querySelector(selector);
    list.replaceChildren();
    for (const calendar of settings.calendars) {
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.name = 'calendar';
        checkbox.value = calendar.id;
        checkbox.checked = settings.selected_calendars.includes(calendar.id);
        label.append(checkbox, document.createTextNode(calendar.name));
        list.appendChild(label);
    }
    if (settings.connected && settings.calendars.length === 0) {
        list.textContent = `No calendars were found in this ${provider} account.`;
    }
}

function renderGoogle(settings) {
    document.querySelector('#google-connect').hidden = settings.connected;
    document.querySelector('#google-connected').hidden = !settings.connected;
    const status = document.querySelector('#google-status');
    status.textContent = settings.connected
        ? `Google Calendar connected. ${settings.last_synced ? `Last import: ${new Date(settings.last_synced).toLocaleString()}.` : 'No events imported yet.'} Times use ${settings.display_time_zone || 'the Pi time zone'}.`
        : 'Connect your Google calendars to this profile.';
    if (settings.last_error) status.textContent += ` ${settings.last_error}`;
    renderCalendars('#google-calendars', settings, 'Google');
}

async function loadSettings(profileId) {
    const [apple, google] = await Promise.all([request('/settings/apple'), request('/settings/google'), updates.load(profileId)]);
    if (getCurrentProfile()?.id === profileId && !panel.hidden) {
        render(apple);
        renderGoogle(google);
    }
}

function showError(error) {
    console.error('Settings error:', error.message);
    const message = document.querySelector('#settings-error');
    message.textContent = error.message;
    message.hidden = false;
}

async function operate(operation) {
    if (busy) return;
    const profileId = getCurrentProfile()?.id;
    if (!profileId) {
        showProfilePanel();
        return;
    }
    busy = true;
    panel.setAttribute('aria-busy', 'true');
    document.querySelector('#settings-open').disabled = true;
    for (const control of panel.querySelectorAll('input, button:not(#settings-close)')) control.disabled = true;
    document.querySelector('#settings-error').hidden = true;
    try {
        await operation(profileId);
    } catch (error) {
        if (getCurrentProfile()?.id === profileId && !panel.hidden) showError(error);
    } finally {
        password.value = '';
        busy = false;
        panel.setAttribute('aria-busy', 'false');
        document.querySelector('#settings-open').disabled = false;
        for (const control of panel.querySelectorAll('input, button:not(#settings-close)')) control.disabled = false;
        updates.refreshControls();
    }
}

document.querySelector('#settings-open').addEventListener('click', () => {
    if (!getCurrentProfile()) {
        showProfilePanel();
        return;
    }
    panel.hidden = false;
    operate(loadSettings);
});

document.querySelector('#settings-close').addEventListener('click', () => {
    panel.hidden = true;
    password.value = '';
});

connectForm.addEventListener('submit', event => {
    event.preventDefault();
    const details = Object.fromEntries(new FormData(connectForm));
    password.value = '';
    operate(async profileId => {
        const settings = await request('/settings/apple', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(details),
        });
        if (getCurrentProfile()?.id === profileId && !panel.hidden) render(settings);
        document.dispatchEvent(new Event('calendarchange'));
    });
});

async function importCalendars(selected) {
    await operate(async profileId => {
        const settings = await request('/settings/apple/sync', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(selected === undefined ? {} : { selected_calendars: selected }),
        });
        if (getCurrentProfile()?.id === profileId && !panel.hidden) render(settings);
        document.dispatchEvent(new Event('calendarchange'));
    });
}

selectionForm.addEventListener('submit', event => {
    event.preventDefault();
    const selected = [...selectionForm.querySelectorAll('input:checked')].map(input => input.value);
    importCalendars(selected);
});
document.querySelector('#apple-sync').addEventListener('click', () => importCalendars());
document.querySelector('#apple-disconnect').addEventListener('click', () => {
    operate(async profileId => {
        await request('/settings/apple', { method: 'DELETE' });
        if (getCurrentProfile()?.id === profileId && !panel.hidden) {
            render({ connected: false, calendars: [], selected_calendars: [] });
        }
        document.dispatchEvent(new Event('calendarchange'));
    });
});

document.querySelector('#google-connect').addEventListener('click', () => {
    operate(async profileId => {
        const result = await request('/settings/google/authorize', { method: 'POST' });
        const url = new URL(result.authorization_url);
        if (url.origin !== 'https://accounts.google.com') throw new Error('Invalid Google sign-in address.');
        if (getCurrentProfile()?.id === profileId && !panel.hidden) window.location.assign(url.href);
    });
});

async function importGoogleCalendars(selected) {
    await operate(async profileId => {
        const settings = await request('/settings/google/sync', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(selected === undefined ? {} : { selected_calendars: selected }),
        });
        if (getCurrentProfile()?.id === profileId && !panel.hidden) renderGoogle(settings);
        document.dispatchEvent(new Event('calendarchange'));
    });
}

document.querySelector('#google-selection').addEventListener('submit', event => {
    event.preventDefault();
    const selected = [...event.currentTarget.querySelectorAll('input:checked')].map(input => input.value);
    importGoogleCalendars(selected);
});
document.querySelector('#google-sync').addEventListener('click', () => importGoogleCalendars());
document.querySelector('#google-disconnect').addEventListener('click', () => {
    operate(async profileId => {
        await request('/settings/google', { method: 'DELETE' });
        if (getCurrentProfile()?.id === profileId && !panel.hidden) {
            renderGoogle({ connected: false, calendars: [], selected_calendars: [] });
        }
        document.dispatchEvent(new Event('calendarchange'));
    });
});

document.addEventListener('profilechange', () => {
    panel.hidden = true;
    password.value = '';
    render({ connected: false, calendars: [], selected_calendars: [] });
    renderGoogle({ connected: false, calendars: [], selected_calendars: [] });
    document.querySelector('#settings-error').hidden = true;
    if (googleResult) {
        if (!getCurrentProfile()) {
            showProfilePanel();
            return;
        }
        const result = googleResult;
        googleResult = null;
        const url = new URL(window.location.href);
        url.searchParams.delete('google');
        window.history.replaceState(null, '', url);
        panel.hidden = false;
        operate(async profileId => {
            await loadSettings(profileId);
            if (result !== 'connected') {
                throw new Error(result === 'denied' ? 'Google sign-in was cancelled. You can try again.'
                    : result === 'expired' ? 'Google sign-in expired or the profile changed. Please try again.'
                    : 'Could not connect Google. Check the OAuth configuration, Calendar API and consent permissions, then try again.');
            }
        });
    }
});
