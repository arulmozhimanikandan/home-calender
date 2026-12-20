import { hourItem } from './hours.mjs';

const hoursPerDay = 24;

const dayItem = document.createElement('div');
dayItem.className = 'day-item';
for (let hourIndex = 0; hourIndex < hoursPerDay; hourIndex++) {
    const hour = hourItem.cloneNode(true);
    const label = document.createElement('div');
    label.className = 'hour-label';
    label.textContent = `${String(hourIndex).padStart(2, '0')}:00`;
    hour.appendChild(label);
    dayItem.appendChild(hour);
}

export { dayItem };