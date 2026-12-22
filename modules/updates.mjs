import { getCurrentProfile } from './profiles.mjs';

function initializeUpdates({ request, operate, panel }) {
    const status = document.querySelector('#updates-status');
    const check = document.querySelector('#updates-check');
    const install = document.querySelector('#updates-install');
    const confirmationPanel = document.querySelector('#updates-confirmation');
    const confirm = document.querySelector('#updates-confirm');
    const banner = document.querySelector('#update-progress');
    const progress = document.querySelector('#update-progress-message');
    const reload = document.querySelector('#update-reload');
    const storageKey = 'calendar-update-job';
    let configured = false;
    let installationEnabled = false;
    let available = null;
    let pendingToken = null;
    let serverPending = false;
    let polling = 0;

    function refreshControls() {
        const busy = panel.getAttribute('aria-busy') === 'true' || Boolean(pendingToken) || serverPending;
        check.disabled = busy || !configured;
        install.disabled = busy || !available || !installationEnabled;
        confirm.disabled = install.disabled;
    }

    function clearConfirmation() {
        available = null;
        install.hidden = true;
        confirmationPanel.hidden = true;
        refreshControls();
    }

    async function load(profileId) {
        const result = await request('/settings/updates');
        if (getCurrentProfile()?.id !== profileId || panel.hidden) return;
        configured = result.configured;
        installationEnabled = result.installation_enabled;
        serverPending = result.pending;
        status.textContent = `Installed version: ${result.current_version}. ${!configured
            ? 'Install the trusted release public key on the Pi to enable update checks.'
            : !installationEnabled ? 'Checks are available. Rerun the Pi installer to enable in-app installation.'
                : 'Check for signed updates from GitHub.'}`;
        if (result.pending) status.textContent += ' An update request is already queued or running.';
        if (result.job) status.textContent += ` Last update: ${result.job.message}`;
        clearConfirmation();
    }

    function monitor(token) {
        pendingToken = token;
        const generation = ++polling;
        const started = performance.now();
        banner.hidden = false;
        reload.hidden = true;
        refreshControls();
        async function poll() {
            if (generation !== polling) return;
            try {
                const response = await fetch('/updates/progress', {
                    cache: 'no-store', headers: { 'X-Update-Token': token }, signal: AbortSignal.timeout(5000),
                });
                if (response.status === 404) {
                    progress.textContent = 'The update request was not found. Check for updates again before retrying.';
                    finish();
                    return;
                }
                if (!response.ok) throw new Error(`Progress request failed (${response.status}).`);
                const job = await response.json();
                if (!['queued', 'checking', 'downloading', 'preparing', 'installing', 'validating', 'complete', 'failed'].includes(job.state) ||
                    typeof job.message !== 'string') throw new Error('Invalid update progress response.');
                progress.textContent = job.message;
                if (['complete', 'failed'].includes(job.state)) {
                    finish();
                    return;
                }
            } catch (error) {
                progress.textContent = `Waiting for the update service or connection: ${error.message}`;
            }
            if (performance.now() - started > 20 * 60000) {
                progress.textContent = 'No final update result received. Check the Pi update-service logs; reload to check progress again.';
                reload.hidden = false;
                return;
            }
            setTimeout(poll, 2000);
        }
        function finish() {
            sessionStorage.removeItem(storageKey);
            pendingToken = null;
            serverPending = false;
            clearConfirmation();
            reload.hidden = false;
        }
        poll();
    }

    check.addEventListener('click', () => operate(async profileId => {
        clearConfirmation();
        status.textContent = 'Checking signed releases...';
        const result = await request('/settings/updates/check', {
            method: 'POST', headers: { 'X-Calendar-Request': 'update' },
        });
        if (getCurrentProfile()?.id !== profileId || panel.hidden) return;
        installationEnabled = result.installation_enabled;
        status.textContent = result.available
            ? `Version ${result.version} is available. Installed: ${result.current_version}.${installationEnabled ? '' : ' Install from the Pi maintenance terminal or rerun its installer.'}`
            : `Version ${result.current_version} is up to date.`;
        if (result.confirmation && installationEnabled) {
            available = { token: result.confirmation, version: result.version };
            install.hidden = false;
        }
    }));
    install.addEventListener('click', () => {
        if (!available) return;
        document.querySelector('#updates-confirm-version').textContent = available.version;
        confirmationPanel.hidden = false;
        confirm.focus();
    });
    document.querySelector('#updates-cancel').addEventListener('click', () => {
        confirmationPanel.hidden = true;
        install.focus();
    });
    confirm.addEventListener('click', () => operate(async () => {
        if (!available) return;
        const token = available.token;
        sessionStorage.setItem(storageKey, token);
        clearConfirmation();
        try {
            await request('/settings/updates/install', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Calendar-Request': 'update' },
                body: JSON.stringify({ confirmation: token }),
            });
        } catch (error) {
            if (error.status) {
                sessionStorage.removeItem(storageKey);
                throw error;
            }
            console.error('Update request connection interrupted:', error);
            progress.textContent = 'The connection interrupted while sending the update. Checking whether it started.';
        }
        monitor(token);
    }));
    reload.addEventListener('click', () => window.location.reload());
    document.querySelector('#settings-close').addEventListener('click', clearConfirmation);
    document.addEventListener('profilechange', clearConfirmation);
    const saved = sessionStorage.getItem(storageKey);
    if (saved && /^[a-f0-9]{64}$/.test(saved)) monitor(saved);
    return { load, refreshControls };
}

export { initializeUpdates };
