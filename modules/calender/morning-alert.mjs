import { dateId } from './calendar-dates.mjs';
import { dateMinutes, displayEventRange, formatTime } from './event-time.mjs';
import { categories } from './categories.mjs';
import { appNow } from './app-clock.mjs';

function getMorningEvent(events, now) {
    if (now.getHours() < 7) return null;
    const dayStart = dateMinutes(dateId(now));
    let earliest = null;
    let earliestStart = Infinity;
    for (const event of events) {
        const { start, end } = displayEventRange(event);
        if (start < dayStart + 1440 && end > dayStart && start < earliestStart) {
            earliest = event;
            earliestStart = start;
        }
    }
    return earliest;
}

function initializeMorningAlert(panel) {
    const title = panel.querySelector('#morning-alert-title');
    const meta = panel.querySelector('#morning-alert-meta');
    const location = panel.querySelector('#morning-alert-location');
    let events = [];
    let dismissedDate = null;

    function refresh() {
        const now = appNow();
        const today = dateId(now);
        const event = dismissedDate === today ? null : getMorningEvent(events, now);
        panel.hidden = !event;
        if (!event) return;
        const category = categories[event.category ?? 'family'];
        const time = event.all_day ? 'All day'
            : displayEventRange(event).start < dateMinutes(today) ? 'Continues from previous day'
                : formatTime(event.hour, event.minute);
        const metaText = `${time} - ${category.label}`;
        const locationText = event.location || '';
        if (title.textContent !== event.title) title.textContent = event.title;
        if (meta.textContent !== metaText) meta.textContent = metaText;
        if (location.textContent !== locationText) location.textContent = locationText;
        location.hidden = !locationText;
    }

    panel.querySelector('#morning-alert-dismiss').addEventListener('click', () => {
        dismissedDate = dateId(appNow());
        panel.hidden = true;
        document.querySelector('#calendar-today').focus();
    });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) refresh();
    });
    document.addEventListener('appclockchange', refresh);
    function tick() {
        refresh();
        setTimeout(tick, 60000 - appNow().getTime() % 60000);
    }
    tick();
    return data => {
        events = data;
        refresh();
    };
}

export { getMorningEvent, initializeMorningAlert };
