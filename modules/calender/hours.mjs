const minutesPerHour = 60;

const hourItem = document.createElement('div');
hourItem.className = 'hour-item';

for (let minute = 0; minute < minutesPerHour; minute++) {
    const minutesItem = document.createElement('div');
    minutesItem.className = 'minutes-item';
    hourItem.appendChild(minutesItem);
}

export { hourItem };