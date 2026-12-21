import { dayItem } from './day.mjs';
import { showEventPopup } from './event-popup.mjs';
import { dateId, weekDates } from './calendar-dates.mjs';
import { appNow } from './app-clock.mjs';

const weekItem = document.createElement('div');
weekItem.className = 'week-item';

const dateFormatter = new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
});

function renderWeek(anchor) {
    weekItem.replaceChildren();
    const today = dateId(appNow());
    for (const date of weekDates(anchor)) {
        const id = dateId(date);
        const dayLabel = document.createElement('div');
        dayLabel.className = 'day-label';
        const weekday = document.createElement('span');
        weekday.className = 'day-weekday';
        weekday.textContent = dateFormatter.format(date);
        const dayNumber = document.createElement('span');
        dayNumber.className = 'day-number';
        dayNumber.textContent = String(date.getDate());
        dayLabel.append(weekday, dayNumber);
        dayLabel.title = date.toLocaleDateString(undefined, { dateStyle: 'full' });
        if (id === today) dayLabel.classList.add('day-today');

        const day = dayItem.cloneNode(true);
        day.dataset.date = id;
        day.querySelectorAll('.hour-item').forEach((hour, hourIndex) => {
            hour.dataset.id = `${id}-${hourIndex}`;
            hour.querySelectorAll('.minutes-item').forEach((minute, minuteIndex) => {
                minute.dataset.id = `${hour.dataset.id}-${minuteIndex}`;
            });
        });
        const dayHours = document.createElement('div');
        dayHours.className = 'day-hours';
        dayHours.append(...day.childNodes);
        day.append(dayLabel, dayHours);
        weekItem.appendChild(day);
        day.addEventListener('click', event => {
            const hour = event.target.closest('.hour-item');
            if (!hour) return;

            showEventPopup(id, hour.dataset.id.split('-').at(-1));
        });
    }
}

export { weekItem, renderWeek };