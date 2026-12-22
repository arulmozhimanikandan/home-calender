const dialog = document.querySelector('#kiosk-maintenance');
const form = document.querySelector('#kiosk-maintenance-form');
const pin = document.querySelector('#kiosk-owner-pin');
const message = document.querySelector('#kiosk-maintenance-error');
const submit = form.querySelector('button[type="submit"]');

document.addEventListener('keydown', event => {
    if (event.ctrlKey && event.altKey && event.shiftKey && !event.metaKey && event.code === 'KeyK' && !event.repeat) {
        event.preventDefault();
        if (!dialog.open) {
            message.hidden = true;
            dialog.showModal();
            pin.focus();
        }
    }
});
dialog.addEventListener('close', () => { pin.value = ''; });
document.querySelector('#kiosk-maintenance-cancel').addEventListener('click', () => dialog.close());
form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    message.hidden = true;
    try {
        const response = await fetch('/kiosk/maintenance', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Calendar-Request': 'kiosk-maintenance' },
            body: JSON.stringify({ pin: pin.value }),
            cache: 'no-store',
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || `Maintenance request failed (${response.status}).`);
        message.textContent = result.message;
        message.hidden = false;
        pin.value = '';
    } catch (error) {
        console.error('Kiosk maintenance failed:', error.message);
        message.textContent = error.message;
        message.hidden = false;
        pin.value = '';
    } finally {
        submit.disabled = false;
    }
});
