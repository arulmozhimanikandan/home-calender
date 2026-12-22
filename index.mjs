import { initializeCalendar } from './modules/calender/calendar-view.mjs';
import { initializeProfiles } from './modules/profiles.mjs';
import './modules/settings.mjs';
import { initializeOffline } from './modules/offline.mjs';
import './modules/kiosk.mjs';

const menu = document.querySelector('.profile-menu');
const menuToggle = document.querySelector('#profile-menu-toggle');
const menuPanel = document.querySelector('#profile-menu-panel');

function closeMenu(restoreFocus = false) {
    menuPanel.hidden = true;
    menuToggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus) menuToggle.focus();
}

menuToggle.addEventListener('click', () => {
    const opening = menuPanel.hidden;
    menuPanel.hidden = !opening;
    menuToggle.setAttribute('aria-expanded', String(opening));
    if (opening) menuPanel.querySelector('button').focus();
});

menuPanel.addEventListener('click', event => {
    if (!(event.target instanceof Element) || !event.target.closest('button')) return;
    closeMenu();
    const dialog = document.querySelector('dialog[open], .profile-panel:not(dialog):not([hidden])');
    if (!dialog) menuToggle.focus();
    else if (!dialog.contains(document.activeElement)) dialog.querySelector('button, input, select').focus();
});

document.addEventListener('click', event => {
    if (!menu.contains(event.target)) closeMenu();
});
menu.addEventListener('focusout', event => {
    if (!menu.contains(event.relatedTarget)) closeMenu();
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !menuPanel.hidden) {
        event.preventDefault();
        closeMenu(true);
    }
});

const starter = async () => {
    await initializeOffline();
    const contentDiv = document.getElementById('content');
    initializeCalendar(contentDiv);
    initializeProfiles();
};

export { starter };