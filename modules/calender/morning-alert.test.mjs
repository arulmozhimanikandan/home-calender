import test from 'node:test';
import assert from 'node:assert/strict';
import { getMorningEvent, initializeMorningAlert } from './morning-alert.mjs';

function event(id, hour, extra = {}) {
    return {
        id, title: `Event ${id}`, date: '2026-12-20', hour, minute: 0,
        end_date: '2026-12-20', end_hour: hour + 1, end_minute: 0,
        category: 'family', source: 'local', ...extra,
    };
}

test('morning selection starts exactly at 07:00 and picks the earliest event today across providers', () => {
    const earliest = event(2, 8, { source: 'google' });
    const events = [
        event(1, 10, { source: 'apple' }),
        event(3, 7, { date: '2026-12-21', end_date: '2026-12-21' }),
        earliest,
    ];
    assert.equal(getMorningEvent(events, new Date(2026, 11, 20, 6, 59, 59, 999)), null);
    assert.equal(getMorningEvent(events, new Date(2026, 11, 20, 7)), earliest);
    assert.equal(getMorningEvent(events, new Date(2026, 11, 20, 23, 59)), earliest);
    assert.deepEqual(events.map(item => item.id), [1, 3, 2]);
    assert.equal(getMorningEvent([], new Date(2026, 11, 20, 7)), null);
});

test('morning selection handles all-day, overnight, legacy, and exclusive midnight ends', () => {
    const now = new Date(2026, 11, 20, 7);
    const allDay = event(1, 0, { all_day: 1, end_date: '2026-12-21', end_hour: 0 });
    const overnight = event(2, 23, { date: '2026-12-19', end_hour: 1 });
    const ended = event(3, 22, { date: '2026-12-19', end_hour: 0 });
    const legacy = { id: 4, date: '2026-12-20', hour: 6, minute: 30 };
    assert.equal(getMorningEvent([event(5, 9), allDay, ended], now), allDay);
    assert.equal(getMorningEvent([allDay, overnight, ended], now), overnight);
    assert.equal(getMorningEvent([ended], now), null);
    assert.equal(getMorningEvent([event(5, 9), legacy], now), legacy);
});

function panelFixture() {
    const elements = new Map();
    for (const id of ['title', 'meta', 'location', 'dismiss']) {
        elements.set(`#morning-alert-${id}`, {
            textContent: '', hidden: false, listeners: new Map(),
            addEventListener(name, listener) { this.listeners.set(name, listener); },
        });
    }
    return { hidden: true, querySelector: selector => elements.get(selector) };
}

test('open-page alert appears at 07:00, keeps dismissal across refreshes, and resets next day or reload', t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(2026, 11, 20, 6, 59, 59, 900) });
    let focusCount = 0;
    const listeners = new Map();
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: {
            hidden: false,
            addEventListener: (name, listener) => listeners.set(name, listener),
            querySelector: () => ({ focus: () => focusCount++ }),
        },
    });
    t.after(() => {
        if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
        else delete globalThis.document;
    });
    const panel = panelFixture();
    const update = initializeMorningAlert(panel);
    const today = event(1, 9, { location: 'School' });
    const tomorrow = event(2, 8, { date: '2026-12-21', end_date: '2026-12-21' });
    update([today, tomorrow]);
    assert.equal(panel.hidden, true);
    t.mock.timers.tick(100);
    assert.equal(panel.hidden, false);
    assert.equal(panel.querySelector('#morning-alert-title').textContent, today.title);
    assert.equal(panel.querySelector('#morning-alert-meta').textContent, '09:00 - Family');
    assert.equal(panel.querySelector('#morning-alert-location').textContent, 'School');
    panel.querySelector('#morning-alert-dismiss').listeners.get('click')();
    assert.equal(panel.hidden, true);
    assert.equal(focusCount, 1);
    update([event(3, 7), today, tomorrow]);
    listeners.get('visibilitychange')();
    t.mock.timers.tick(60000);
    assert.equal(panel.hidden, true);
    t.mock.timers.tick(17 * 60 * 60 * 1000 - 60000);
    assert.equal(panel.hidden, true);
    t.mock.timers.tick(7 * 60 * 60 * 1000);
    assert.equal(panel.hidden, false);
    assert.equal(panel.querySelector('#morning-alert-title').textContent, tomorrow.title);
    assert.equal(panel.querySelector('#morning-alert-location').hidden, true);
    panel.querySelector('#morning-alert-dismiss').listeners.get('click')();
    assert.equal(panel.hidden, true);
    const reloadedPanel = panelFixture();
    initializeMorningAlert(reloadedPanel)([tomorrow]);
    assert.equal(reloadedPanel.hidden, false);
});
