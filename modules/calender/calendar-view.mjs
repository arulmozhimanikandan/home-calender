import { weekItem, renderWeek } from './week.mjs';
import { monthItem, renderMonth } from './month.mjs';
import { dateId, weekDates, shiftDate } from './calendar-dates.mjs';
import { renderEvents } from './event-blocks.mjs';
import { eventRange } from './event-time.mjs';
import { hideEventPopup, hasEventChanges, updateSaveButton } from './event-popup.mjs';
import { getCurrentProfile, showProfilePanel, requestSignIn } from '../profiles.mjs';
import { initializeMorningAlert } from './morning-alert.mjs';
import { appNow } from './app-clock.mjs';

let content;
let view = 'week';
let anchor = appNow();
anchor.setHours(12, 0, 0, 0);
let events = [];
let loadNumber = 0;
let updateMorningAlert;

function renderCurrentEvents(data = events) {
    if (view === 'month') renderMonth(anchor, data);
    else renderEvents(weekItem, data);
}

function showView() {
    if (view === 'week') renderWeek(anchor);
    renderCurrentEvents();
    content.replaceChildren(view === 'week' ? weekItem : monthItem);
    content.scrollTop = 0;
    content.scrollLeft = 0;
    const dates = weekDates(anchor);
    document.querySelector('#calendar-title').textContent = view === 'month'
        ? anchor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
        : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).formatRange(dates[0], dates[6]);
    for (const button of document.querySelectorAll('[data-calendar-view]')) {
        button.setAttribute('aria-pressed', String(button.dataset.calendarView === view));
    }
    document.querySelector('#calendar-prev').setAttribute('aria-label', `Previous ${view}`);
    document.querySelector('#calendar-next').setAttribute('aria-label', `Next ${view}`);
}

async function updateCalendar() {
    const number = ++loadNumber;
    const response = await fetch('/events');
    if (number !== loadNumber) return;
    if (!response.ok) throw new Error(`Unable to load events (${response.status}).`);
    const result = await response.json();
    if (number !== loadNumber) return;
    renderCurrentEvents(result);
    events = result;
    updateMorningAlert(events);
    document.querySelector('#calendar-error').hidden = true;
}

function showError(error) {
    console.error('Calendar error:', error);
    const message = document.querySelector('#event-popup').style.display === 'block'
        ? document.querySelector('#event-error') : document.querySelector('#calendar-error');
    message.textContent = error.message;
    message.hidden = false;
}

function initializeCalendar(container) {
    content = container;
    anchor = appNow();
    anchor.setHours(12, 0, 0, 0);
    updateMorningAlert = initializeMorningAlert(document.querySelector('#morning-alert'));
    showView();
    updateCalendar().catch(showError);
    let displayedToday = dateId(appNow());
    document.addEventListener('appclockchange', () => {
        anchor = appNow();
        anchor.setHours(12, 0, 0, 0);
        displayedToday = dateId(appNow());
        showView();
    });
    setInterval(() => {
        const today = dateId(appNow());
        if (today !== displayedToday) {
            displayedToday = today;
            showView();
        }
    }, 60000);
}

for (const button of document.querySelectorAll('[data-calendar-view]')) {
    button.addEventListener('click', () => {
        view = button.dataset.calendarView;
        showView();
    });
}
for (const [selector, direction] of [['#calendar-prev', -1], ['#calendar-next', 1]]) {
    document.querySelector(selector).addEventListener('click', () => {
        anchor = shiftDate(anchor, view, direction);
        showView();
    });
}
document.querySelector('#calendar-today').addEventListener('click', () => {
    anchor = appNow();
    anchor.setHours(12, 0, 0, 0);
    showView();
});
document.addEventListener('calendarchange', () => updateCalendar().catch(showError));

const eventForm = document.querySelector('#event-form');
const saveButton = eventForm.querySelector('button[type="submit"]');
let saving = false;
eventForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || eventForm.dataset.mode === 'view') return;
    if (!getCurrentProfile()) {
        showProfilePanel();
        return;
    }
    const editing = eventForm.dataset.mode === 'edit';
    if (editing && !hasEventChanges()) return;
    const details = Object.fromEntries(new FormData(eventForm));
    try {
        eventRange(details);
    } catch (error) {
        showError(error);
        return;
    }
    saving = true;
    eventForm.dataset.saving = 'true';
    saveButton.disabled = true;
    document.querySelector('#event-error').hidden = true;
    try {
        const response = await fetch(editing ? `/events/${eventForm.dataset.eventId}` : '/events', {
            method: editing ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(details),
        });
        if (!response.ok) {
            if (response.status === 401) requestSignIn();
            throw new Error(`Event was not saved (${response.status}): ${await response.text()}`);
        }
        eventForm.reset();
        hideEventPopup();
        await updateCalendar();
    } catch (error) {
        showError(error);
    } finally {
        saving = false;
        delete eventForm.dataset.saving;
        updateSaveButton();
    }
});

export { initializeCalendar };
