import { getCurrentProfile, showProfilePanel } from '../profiles.mjs';
import { categories } from './categories.mjs';

const eventPopup = document.querySelector('#event-popup');
const categorySelect = eventPopup.querySelector('#category');
for (const [value, category] of Object.entries(categories)) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = category.label;
    categorySelect.appendChild(option);
}

for (const [field, count] of [['hour', 24], ['minute', 60], ['end-hour', 24], ['end-minute', 60]]) {
    const select = eventPopup.querySelector(`#${field}`);
    for (let value = 0; value < count; value++) {
        const option = document.createElement('option');
        option.value = String(value);
        option.textContent = String(value).padStart(2, '0');
        select.appendChild(option);
    }
}

const eventForm = eventPopup.querySelector('#event-form');
const startDate = eventForm.querySelector('#date');
const startHour = eventForm.querySelector('#hour');
const startMinute = eventForm.querySelector('#minute');
const endDate = eventForm.querySelector('#end-date');
const endHour = eventForm.querySelector('#end-hour');
const endMinute = eventForm.querySelector('#end-minute');
const editButton = eventForm.querySelector('#event-edit');
const saveButton = eventForm.querySelector('button[type="submit"]');
let originalValues = {};
let importedEvent = false;

function hasEventChanges() {
    return [...eventForm.querySelectorAll('input, select')]
        .some(field => field.value !== originalValues[field.name]);
}

function updateSaveButton() {
    saveButton.textContent = eventForm.dataset.mode === 'create' ? 'Save' : 'Update';
    saveButton.disabled = eventForm.dataset.saving === 'true' ||
        !getCurrentProfile() ||
        eventForm.dataset.mode === 'view' ||
        importedEvent ||
        (eventForm.dataset.mode === 'edit' && !hasEventChanges());
}

eventForm.addEventListener('input', updateSaveButton);
eventForm.addEventListener('change', updateSaveButton);
editButton.addEventListener('click', () => {
    if (importedEvent) return;
    if (!getCurrentProfile()) {
        showProfilePanel();
        return;
    }
    setReadOnly(false);
    eventForm.dataset.mode = 'edit';
    document.querySelector('#event-popup-title').textContent = 'Edit event';
    updateEndTime();
    updateSaveButton();
});

function updateEndTime() {
    endDate.min = startDate.value;
    const sameDate = startDate.value !== '' && endDate.value === startDate.value;
    for (const option of endHour.options) {
        option.disabled = sameDate && Number(option.value) < Number(startHour.value);
    }
    if (endHour.selectedOptions[0]?.disabled) {
        endHour.value = startHour.value;
    }
    const sameHour = sameDate && endHour.value === startHour.value;
    for (const option of endMinute.options) {
        option.disabled = sameHour && Number(option.value) < Number(startMinute.value);
    }
    if (endMinute.selectedOptions[0]?.disabled) {
        endMinute.value = startMinute.value;
    }
}

startDate.addEventListener('change', () => {
    endDate.value = startDate.value;
    updateEndTime();
    updateSaveButton();
});
for (const field of [startHour, startMinute, endDate, endHour]) {
    field.addEventListener('change', updateEndTime);
}
eventForm.addEventListener('reset', () => {
    queueMicrotask(() => {
        endHour.value = '0';
        endMinute.value = '0';
        updateEndTime();
    });
});

for (const button of eventPopup.querySelectorAll('#event-close, #event-cancel')) {
    button.addEventListener('click', () => {
        eventForm.reset();
        hideEventPopup();
    });
}

function showEventPopup(date, hour) {
    if (!getCurrentProfile()) {
        showProfilePanel();
        return;
    }
    importedEvent = false;
    if (eventForm.dataset.mode === 'view' || eventForm.dataset.mode === 'edit') {
        for (const field of eventForm.querySelectorAll('input, select')) {
            field.value = field.tagName === 'SELECT' ? field.options[0].value : '';
        }
        delete eventForm.dataset.eventId;
        originalValues = {};
    }
    setReadOnly(false);
    startDate.value = date;
    endDate.value = date;
    startHour.value = hour;
    endHour.value = hour;
    updateEndTime();
    document.querySelector('#event-error').hidden = true;
    eventPopup.style.display = 'block';
}

function showEventDetails(event) {
    importedEvent = event.source !== undefined && event.source !== 'local';
    for (const field of eventForm.querySelectorAll('input, select')) {
        const value = field.name === 'category' ? event.category ?? 'family' : event[field.name];
        field.value = value == null ? '' : String(value);
    }
    originalValues = Object.fromEntries(
        [...eventForm.querySelectorAll('input, select')].map(field => [field.name, field.value])
    );
    eventForm.dataset.eventId = String(event.id);
    setReadOnly(true);
    if (importedEvent) {
        const provider = event.source === 'google' ? 'Google Calendar' : 'Apple Calendar';
        document.querySelector('#event-popup-title').textContent = `${provider} event (read-only)`;
    }
    document.querySelector('#event-error').hidden = true;
    eventPopup.style.display = 'block';
}

function setReadOnly(readOnly) {
    eventForm.dataset.mode = readOnly ? 'view' : 'create';
    for (const field of eventForm.querySelectorAll('input, select, button[type="submit"]')) {
        field.disabled = readOnly;
    }
    document.querySelector('#event-popup-title').textContent = readOnly ? 'Event details' : 'Add event';
    editButton.hidden = !readOnly || !getCurrentProfile() || importedEvent;
    updateSaveButton();
}

function hideEventPopup() {
    eventPopup.style.display = 'none';
}

document.addEventListener('profilechange', () => {
    if (!getCurrentProfile()) hideEventPopup();
    editButton.hidden = eventForm.dataset.mode !== 'view' || !getCurrentProfile() || importedEvent;
    updateSaveButton();
});

export { showEventPopup, showEventDetails, hideEventPopup, hasEventChanges, updateSaveButton };

