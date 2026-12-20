const panel = document.querySelector('#profile-panel');
const loginForm = document.querySelector('#profile-login');
const createForm = document.querySelector('#profile-create');
const avatars = { cat: '🐱', dog: '🐶', fox: '🦊', owl: '🦉' };
let currentProfile = null;
let profiles = [];

function getCurrentProfile() {
    return currentProfile;
}

async function request(url, options) {
    const response = await fetch(url, options);
    if (!response.ok) {
        throw new Error(`Profile request failed (${response.status}): ${await response.text()}`);
    }
    return response.status === 204 ? null : response.json();
}

function renderProfiles() {
    const status = document.querySelector('#current-profile');
    status.textContent = currentProfile
        ? `${avatars[currentProfile.avatar]} ${currentProfile.name}` : 'Family calendar - signed out';
    status.style.borderColor = currentProfile ? currentProfile.calendar_color : '';
    document.querySelector('#profile-open').textContent = currentProfile ? 'Switch member' : 'Sign in';
    document.querySelector('#profile-add').hidden = !currentProfile;
    document.querySelector('#profile-logout').hidden = !currentProfile;
    loginForm.hidden = profiles.length === 0;
    createForm.hidden = profiles.length > 0 && !currentProfile;
    const select = document.querySelector('#profile-select');
    select.replaceChildren();
    for (const profile of profiles) {
        const option = document.createElement('option');
        option.value = String(profile.id);
        option.textContent = `${avatars[profile.avatar]} ${profile.name}`;
        select.appendChild(option);
    }
    if (currentProfile) select.value = String(currentProfile.id);
    document.dispatchEvent(new Event('profilechange'));
}

async function loadProfiles() {
    const [members, session] = await Promise.all([request('/profiles'), request('/session')]);
    profiles = members;
    currentProfile = session.profile;
    renderProfiles();
}

function showProfilePanel() {
    document.querySelector('#profile-error').hidden = true;
    panel.hidden = false;
    (profiles.length ? document.querySelector('#profile-select') : document.querySelector('#profile-name')).focus();
}

function requestSignIn() {
    currentProfile = null;
    renderProfiles();
    showProfilePanel();
}

function showError(error) {
    console.error('Profile error:', error.message);
    const message = document.querySelector('#profile-error');
    message.textContent = error.message;
    message.hidden = false;
    panel.hidden = false;
}

async function initializeProfiles() {
    try {
        await loadProfiles();
        if (profiles.length === 0) showProfilePanel();
    } catch (error) {
        showError(error);
    }
}

for (const id of ['profile-open', 'profile-add']) {
    document.querySelector(`#${id}`).addEventListener('click', showProfilePanel);
}
document.querySelector('#profile-close').addEventListener('click', () => {
    panel.hidden = true;
    loginForm.querySelector('input[type="password"]').value = '';
    createForm.querySelector('input[type="password"]').value = '';
});

for (const [form, endpoint] of [[loginForm, '/session'], [createForm, '/profiles']]) {
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const button = form.querySelector('button[type="submit"]');
        if (button.disabled) return;
        button.disabled = true;
        document.querySelector('#profile-error').hidden = true;
        const details = Object.fromEntries(new FormData(form));
        try {
            await request(endpoint, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(details),
            });
            form.reset();
            await loadProfiles();
            panel.hidden = true;
        } catch (error) {
            showError(error);
        } finally {
            form.querySelector('input[type="password"]').value = '';
            button.disabled = false;
        }
    });
}

document.querySelector('#profile-logout').addEventListener('click', async () => {
    try {
        await request('/session', { method: 'DELETE' });
        currentProfile = null;
        renderProfiles();
    } catch (error) {
        showError(error);
    }
});

export { initializeProfiles, getCurrentProfile, showProfilePanel, requestSignIn };
