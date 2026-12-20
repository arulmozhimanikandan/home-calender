import { dateMinutes, displayEventRange, formatTime } from './event-time.mjs';
import { showEventDetails } from './event-popup.mjs';
import { categories } from './categories.mjs';

function renderEvents(week, events) {
    const ranges = events.map(event => {
        const categoryId = event.category ?? 'family';
        if (!Object.hasOwn(categories, categoryId)) {
            throw new Error(`Unknown event category: ${categoryId}`);
        }
        const category = categories[categoryId];
        return { event, ...displayEventRange(event), category };
    });

    for (const day of week.querySelectorAll('.day-item')) {
        const dayStart = dateMinutes(day.dataset.date);
        const dayEnd = dayStart + 1440;
        const segments = ranges
            .filter(range => range.start < dayEnd && range.end > dayStart)
            .map(range => ({
                ...range,
                start: Math.max(range.start, dayStart) - dayStart,
                end: Math.min(range.end, dayEnd) - dayStart,
            }))
            .sort((a, b) => a.start - b.start || a.end - b.end);

        const laneEnds = [];
        for (const segment of segments) {
            let lane = laneEnds.findIndex(end => end <= segment.start);
            if (lane === -1) lane = laneEnds.length;
            laneEnds[lane] = segment.end;
            segment.lane = lane;
        }

        day.querySelector('.day-events')?.remove();
        const layer = document.createElement('div');
        layer.className = 'day-events';
        for (const segment of segments) {
            const block = document.createElement('div');
            block.className = 'calendar-event';
            if (segment.legacy) block.classList.add('calendar-event-legacy');
            if (!segment.legacy && segment.end - segment.start < 30) {
                block.classList.add('calendar-event-short');
            }
            block.dataset.eventId = String(segment.event.id);
            block.setAttribute('role', 'button');
            block.tabIndex = 0;
            block.addEventListener('click', event => {
                event.stopPropagation();
                showEventDetails(segment.event);
            });
            block.addEventListener('keydown', event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    block.click();
                }
            });
            const title = document.createElement('span');
            title.className = 'calendar-event-title';
            title.textContent = segment.event.title;
            block.appendChild(title);
            if (!segment.legacy) {
                const time = document.createElement('span');
                time.className = 'calendar-event-time';
                time.textContent = segment.event.all_day
                    ? 'All day'
                    : `${formatTime(segment.event.hour, segment.event.minute)} - ${formatTime(segment.event.end_hour, segment.event.end_minute)}`;
                block.appendChild(time);
            }
            block.title = segment.legacy
                ? `${segment.event.title} (end time not set)`
                : `${segment.event.title}: ${segment.event.date} ${formatTime(segment.event.hour, segment.event.minute)} to ${segment.event.end_date} ${formatTime(segment.event.end_hour, segment.event.end_minute)}`;
            block.style.top = `${segment.start / 1440 * 100}%`;
            block.style.height = `${(segment.end - segment.start) / 1440 * 100}%`;
            block.style.left = `${segment.lane / laneEnds.length * 100}%`;
            block.style.width = `${100 / laneEnds.length}%`;
            block.style.borderColor = segment.category.color;
            block.style.backgroundColor = segment.category.color;
            block.title += ` [${segment.category.label}]`;
            if (segment.event.creator_name) block.title += ` (${segment.event.creator_name})`;
            if (segment.event.source === 'apple') block.title += ' - Apple Calendar (read-only)';
            if (segment.event.source === 'google') block.title += ' - Google Calendar (read-only)';
            layer.appendChild(block);
        }
        day.querySelector('.day-hours').appendChild(layer);
    }
}

export { renderEvents };
