import { dateId, monthDates } from './calendar-dates.mjs';
import { dateMinutes, displayEventRange, formatTime } from './event-time.mjs';
import { showEventPopup, showEventDetails } from './event-popup.mjs';
import { categories } from './categories.mjs';
import { appNow } from './app-clock.mjs';

const monthItem = document.createElement('div');
monthItem.className = 'month-item';
const weekdayFormatter = new Intl.DateTimeFormat(undefined, { weekday: 'short' });

function renderMonth(anchor, events) {
    const dates = monthDates(anchor);
    const today = dateId(appNow());
    const ranges = events.map(event => {
        const categoryId = event.category ?? 'family';
        if (!Object.hasOwn(categories, categoryId)) throw new Error(`Unknown event category: ${categoryId}`);
        return { event, ...displayEventRange(event), category: categories[categoryId] };
    }).sort((a, b) => Number(b.event.all_day || 0) - Number(a.event.all_day || 0) || a.start - b.start || a.end - b.end);
    monthItem.replaceChildren();
    monthItem.style.gridTemplateRows = `40px repeat(${dates.length / 7}, minmax(120px, 1fr))`;
    for (const date of dates.slice(0, 7)) {
        const header = document.createElement('div');
        header.className = 'month-weekday';
        header.textContent = weekdayFormatter.format(date);
        monthItem.appendChild(header);
    }
    for (const date of dates) {
        const id = dateId(date);
        const dayStart = dateMinutes(id);
        const day = document.createElement('div');
        day.className = 'month-day';
        day.dataset.date = id;
        if (date.getMonth() !== anchor.getMonth()) day.classList.add('month-outside');
        const number = document.createElement('button');
        number.type = 'button';
        number.className = 'month-date';
        number.textContent = String(date.getDate());
        number.setAttribute('aria-label', `Add event on ${date.toLocaleDateString(undefined, { dateStyle: 'full' })}`);
        if (id === today) number.classList.add('month-today');
        day.appendChild(number);
        day.addEventListener('click', () => showEventPopup(id, '0'));
        for (const range of ranges.filter(range => range.start < dayStart + 1440 && range.end > dayStart)) {
            const { event, category } = range;
            const block = document.createElement('button');
            block.type = 'button';
            block.className = 'month-event';
            block.dataset.eventId = String(event.id);
            block.style.backgroundColor = category.color;
            const time = document.createElement('span');
            time.className = 'month-event-time';
            time.textContent = event.all_day ? 'All day' : range.start < dayStart ? 'Continues' : formatTime(event.hour, event.minute);
            const title = document.createElement('span');
            title.className = 'month-event-title';
            title.textContent = event.title;
            block.append(time, title);
            const provider = event.source === 'google' ? ' - Google Calendar (read-only)'
                : event.source === 'apple' ? ' - Apple Calendar (read-only)' : '';
            block.title = `${event.title} [${category.label}]${provider}`;
            block.addEventListener('click', click => {
                click.stopPropagation();
                showEventDetails(event);
            });
            day.appendChild(block);
        }
        monthItem.appendChild(day);
    }
}

export { monthItem, renderMonth };
