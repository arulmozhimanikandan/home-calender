import express from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { createEvent, getEvents, updateEvent, getEventSource } from './modules/db/services/event.services.mjs';
import { eventRange } from './modules/calender/event-time.mjs';
import { categories } from './modules/calender/categories.mjs';
import { randomBytes } from 'node:crypto';
import { getProfiles, getProfile, createProfile, verifyPin } from './modules/db/services/profile.services.mjs';
import { getAppleSettings, connectApple, syncApple, disconnectApple } from './modules/db/services/apple.services.mjs';
import { AppleError } from './modules/db/services/apple-client.mjs';
import { CredentialError } from './modules/db/services/credentials.mjs';
import { getGoogleSettings, connectGoogle, syncGoogle, disconnectGoogle } from './modules/db/services/google.services.mjs';
import { GoogleError, googleConfiguration, createGoogleAuthorization } from './modules/db/services/google-client.mjs';
import { updateManager, UpdateError } from './modules/db/services/updates.services.mjs';
import { kioskManager, KioskError } from './modules/db/services/kiosk.services.mjs';

const app = express();
const port = 3000;
const applicationVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
const frontendRoot = existsSync('dist') ? 'dist' : '.';
if (frontendRoot === 'dist') {
    for (const file of ['index.html', 'index.mjs', 'style.css']) {
        if (!existsSync(`dist/${file}`)) throw new Error(`Incomplete browser build: dist/${file}. Run npm run build.`);
    }
}

app.use(express.json({ limit: '16kb' }));
app.use((req, res, next) => {
    if (!['/health', '/updates/progress'].includes(req.path) && existsSync('.calendar-maintenance')) {
        return res.status(503).json({ message: 'Calendar maintenance in progress. Please reload shortly.' });
    }
    next();
});
app.get('/health', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ version: applicationVersion });
});
app.use(['/profiles', '/session', '/settings', '/kiosk'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});
if (frontendRoot === '.') app.use('/modules/calender', express.static('modules/calender'));
const frontendFiles = frontendRoot === 'dist'
    ? ['index.mjs', 'style.css'] : ['index.mjs', 'style.css', 'modules/profiles.mjs', 'modules/settings.mjs', 'modules/offline.mjs', 'modules/updates.mjs', 'modules/kiosk.mjs'];
for (const file of frontendFiles) {
    app.get(`/${file}`, (req, res) => res.sendFile(file, { root: frontendRoot }));
}

const sessions = new Map();
const failedLogins = new Map();
const googleAuthorizations = new Map();
const sessionDuration = 60 * 60 * 1000;
const lockDuration = 15 * 60 * 1000;

let connectionCheck;
let connectionCheckedAt = 0;
app.get('/connectivity', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!connectionCheck || Date.now() - connectionCheckedAt > 15000) {
        connectionCheckedAt = Date.now();
        connectionCheck = (async () => {
            try {
                const response = await fetch('https://www.gstatic.com/generate_204', {
                    redirect: 'error', signal: AbortSignal.timeout(3500),
                });
                await response.body?.cancel();
                return response.status === 204;
            } catch (error) {
                console.warn('Internet connectivity probe failed:', error.message);
                return false;
            }
        })();
    }
    res.json({ online: await connectionCheck });
});

function cookieValue(req, name) {
    return (req.headers.cookie || '').split(';').map(part => part.trim())
        .find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

function sessionToken(req) {
    return cookieValue(req, 'family_session');
}

function currentProfile(req) {
    const token = sessionToken(req);
    const session = sessions.get(token);
    if (!session) return null;
    if (session.expires <= Date.now()) {
        sessions.delete(token);
        return null;
    }
    return getProfile(session.profileId) || null;
}

function startSession(req, res, profile) {
    sessions.delete(sessionToken(req));
    for (const [token, session] of sessions) {
        if (session.expires <= Date.now()) sessions.delete(token);
    }
    const token = randomBytes(32).toString('hex');
    sessions.set(token, { profileId: profile.id, expires: Date.now() + sessionDuration });
    res.cookie('family_session', token, {
        httpOnly: true, sameSite: 'strict', secure: req.secure,
        path: '/', maxAge: sessionDuration,
    });
}

function requireProfile(req, res, next) {
    req.profile = currentProfile(req);
    if (!req.profile) return res.status(401).json({ message: 'Sign in to add or edit events.' });
    next();
}

function secureOrLocal(req) {
    return req.secure || ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
}

function updateRequest(req, res, next) {
    if (!secureOrLocal(req) || req.get('X-Calendar-Request') !== 'update' ||
        req.get('Sec-Fetch-Site') === 'cross-site' ||
        (req.get('origin') && req.get('origin') !== `${req.protocol}://${req.get('host')}`)) {
        return res.status(403).json({ message: 'Manage updates from this device or the same HTTPS calendar page.' });
    }
    next();
}

function updateFailure(error, res) {
    console.error('Calendar update request failed:', error);
    res.status(error instanceof UpdateError ? error.status : 502).json({
        message: error instanceof UpdateError ? error.message
            : 'Could not manage the update. Check internet access, signed releases, and the Pi update-service configuration.',
    });
}

app.post('/kiosk/maintenance', (req, res) => {
    const host = req.get('host');
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
        !['localhost:3000', '127.0.0.1:3000', '[::1]:3000'].includes(host) ||
        req.get('X-Calendar-Request') !== 'kiosk-maintenance' ||
        req.get('Sec-Fetch-Site') === 'cross-site' ||
        (req.get('origin') && req.get('origin') !== `http://${host}`)) {
        return res.status(403).json({ message: 'Owner maintenance is available only on the Pi.' });
    }
    try {
        kioskManager.requestMaintenance(req.body?.pin);
        res.status(202).json({ message: 'Owner maintenance started. The kiosk will reopen after five minutes.' });
    } catch (error) {
        console.error('Kiosk maintenance request failed:', error);
        res.status(error instanceof KioskError ? error.status : 500).json({
            message: error instanceof KioskError ? error.message : 'Could not start kiosk maintenance. Check the Pi logs.',
        });
    }
});

app.get('/settings/updates', requireProfile, async (req, res) => {
    try { res.json(await updateManager.status()); } catch (error) { updateFailure(error, res); }
});
app.post('/settings/updates/check', requireProfile, updateRequest, async (req, res) => {
    try { res.json(await updateManager.check(req.profile.id)); } catch (error) { updateFailure(error, res); }
});
app.post('/settings/updates/install', requireProfile, updateRequest, async (req, res) => {
    try { res.status(202).json(await updateManager.install(req.profile.id, req.body?.confirmation)); } catch (error) { updateFailure(error, res); }
});
app.get('/updates/progress', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { res.json(await updateManager.progress(req.get('X-Update-Token'))); } catch (error) { updateFailure(error, res); }
});

app.get('/profiles', (req, res) => res.json(getProfiles()));
app.get('/session', (req, res) => res.json({ profile: currentProfile(req) }));

app.post('/profiles', (req, res) => {
    const firstProfile = getProfiles().length === 0;
    if (!firstProfile && !currentProfile(req)) {
        return res.status(401).json({ message: 'Sign in to add a family member.' });
    }
    const details = req.body;
    if (!details || typeof details.name !== 'string' || !details.name.trim() ||
        details.name.trim().length > 80 || typeof details.calendar_color !== 'string' ||
        !/^#[0-9a-f]{6}$/i.test(details.calendar_color) ||
        !['cat', 'dog', 'fox', 'owl'].includes(details.avatar) ||
        typeof details.pin !== 'string' || !/^\d{6}$/.test(details.pin)) {
        return res.status(400).json({ message: 'Enter a name, color, avatar and six-digit PIN.' });
    }
    const profile = createProfile(details);
    if (firstProfile) startSession(req, res, profile);
    res.status(201).json({ profile });
});

app.post('/session', (req, res) => {
    const now = Date.now();
    for (const [key, failure] of failedLogins) {
        if (failure.expires <= now) failedLogins.delete(key);
    }
    const failure = failedLogins.get(req.ip);
    if (failure?.count >= 5) {
        res.set('Retry-After', String(Math.ceil((failure.expires - now) / 1000)));
        return res.status(429).json({ message: 'Too many incorrect PINs. Try again in 15 minutes.' });
    }
    const { profile_id, pin } = req.body || {};
    const id = Number(profile_id);
    if (!Number.isSafeInteger(id) || id < 1 || typeof pin !== 'string' ||
        !/^\d{6}$/.test(pin) || !verifyPin(id, pin)) {
        failedLogins.set(req.ip, { count: (failure?.count || 0) + 1, expires: failure?.expires || now + lockDuration });
        return res.status(401).json({ message: 'Incorrect profile or PIN.' });
    }
    failedLogins.delete(req.ip);
    const profile = getProfile(id);
    startSession(req, res, profile);
    res.json({ profile });
});

app.delete('/session', (req, res) => {
    sessions.delete(sessionToken(req));
    res.clearCookie('family_session', { path: '/', httpOnly: true, sameSite: 'strict', secure: req.secure });
    res.sendStatus(204);
});

function integrationFailure(error, res, provider) {
    console.error(`${provider} operation failed:`, { name: error.name, status: error.status });
    const known = error instanceof AppleError || error instanceof GoogleError || error instanceof CredentialError;
    const status = known ? error.status : 500;
    res.status(status).json({
        message: known ? error.message : `The ${provider} operation failed. Existing events have been kept.`,
    });
}

app.get('/settings/apple', requireProfile, (req, res) => {
    res.json(getAppleSettings(req.profile.id));
});

app.post('/settings/apple', requireProfile, async (req, res) => {
    if (!secureOrLocal(req)) {
        return res.status(403).json({ message: 'Connect iCloud on this device using localhost, or use HTTPS.' });
    }
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
        typeof password !== 'string' || !/^[a-z0-9]{4}(?:-[a-z0-9]{4}){3}$/i.test(password.trim())) {
        return res.status(400).json({ message: 'Enter your Apple Account email and an app-specific password (xxxx-xxxx-xxxx-xxxx).' });
    }
    try {
        res.status(201).json(await connectApple(req.profile.id, email.trim(), password.trim()));
    } catch (error) {
        integrationFailure(error, res, 'iCloud');
    }
});

app.post('/settings/apple/sync', requireProfile, async (req, res) => {
    try {
        res.json(await syncApple(req.profile.id, req.body?.selected_calendars));
    } catch (error) {
        integrationFailure(error, res, 'iCloud');
    }
});

app.delete('/settings/apple', requireProfile, async (req, res) => {
    try {
        await disconnectApple(req.profile.id);
        res.sendStatus(204);
    } catch (error) {
        integrationFailure(error, res, 'iCloud');
    }
});

app.get('/settings/google', requireProfile, (req, res) => {
    res.json(getGoogleSettings(req.profile.id));
});

app.post('/settings/google/authorize', requireProfile, (req, res) => {
    try {
        if (!secureOrLocal(req)) throw new GoogleError('Connect Google on this device using localhost, or use HTTPS.', 403);
        const configuration = googleConfiguration();
        if (req.get('host') !== new URL(configuration.redirectUri).host) {
            throw new GoogleError('Open the calendar at the same host and port as GOOGLE_REDIRECT_URI before connecting.', 400);
        }
        for (const [state, pending] of googleAuthorizations) {
            if (pending.expires <= Date.now() || pending.profileId === req.profile.id) googleAuthorizations.delete(state);
        }
        const authorization = createGoogleAuthorization();
        const secure = new URL(configuration.redirectUri).protocol === 'https:';
        googleAuthorizations.set(authorization.state, {
            profileId: req.profile.id, sessionToken: sessionToken(req), verifier: authorization.verifier,
            expires: Date.now() + 10 * 60 * 1000, secure,
        });
        // A separate Lax cookie survives Google's cross-site callback; family sessions remain Strict.
        res.cookie('google_oauth_state', authorization.state, {
            httpOnly: true, sameSite: 'lax', secure,
            path: '/settings/google/callback', maxAge: 10 * 60 * 1000,
        });
        res.json({ authorization_url: authorization.url });
    } catch (error) {
        integrationFailure(error, res, 'Google');
    }
});

app.get('/settings/google/callback', async (req, res) => {
    res.set('Referrer-Policy', 'no-referrer');
    const state = req.query.state;
    const pending = typeof state === 'string' ? googleAuthorizations.get(state) : undefined;
    if (!pending || cookieValue(req, 'google_oauth_state') !== state) {
        return res.redirect('/?google=expired');
    }
    googleAuthorizations.delete(state);
    res.clearCookie('google_oauth_state', { path: '/settings/google/callback', httpOnly: true, sameSite: 'lax', secure: pending.secure });
    const session = sessions.get(pending.sessionToken);
    if (pending.expires <= Date.now() || !session || session.expires <= Date.now() ||
        session.profileId !== pending.profileId || !getProfile(pending.profileId)) {
        return res.redirect('/?google=expired');
    }
    if (req.query.error) return res.redirect(req.query.error === 'access_denied' ? '/?google=denied' : '/?google=error');
    if (typeof req.query.code !== 'string' || !req.query.code || req.query.code.length > 4096) {
        return res.redirect('/?google=error');
    }
    try {
        await connectGoogle(pending.profileId, req.query.code, pending.verifier);
        res.redirect('/?google=connected');
    } catch (error) {
        console.error('Google connection failed:', { name: error.name, status: error.status });
        res.redirect('/?google=error');
    }
});

app.post('/settings/google/sync', requireProfile, async (req, res) => {
    try {
        res.json(await syncGoogle(req.profile.id, req.body?.selected_calendars));
    } catch (error) {
        integrationFailure(error, res, 'Google');
    }
});

app.delete('/settings/google', requireProfile, async (req, res) => {
    try {
        for (const [state, pending] of googleAuthorizations) {
            if (pending.profileId === req.profile.id) googleAuthorizations.delete(state);
        }
        await disconnectGoogle(req.profile.id);
        res.sendStatus(204);
    } catch (error) {
        integrationFailure(error, res, 'Google');
    }
});

app.get('/', (req, res) => {
    res.sendFile('index.html', { root: frontendRoot });
});

function validateEvent(req, res, next) {
    const event = req.body;
    if (!event || typeof event.title !== 'string' || !event.title.trim() ||
        (event.description !== undefined && typeof event.description !== 'string') ||
        (event.location !== undefined && typeof event.location !== 'string')) {
        return res.status(400).json({ message: 'Enter a title and valid event details.' });
    }
    if (event.category !== undefined &&
        (typeof event.category !== 'string' || !Object.hasOwn(categories, event.category))) {
        return res.status(400).json({ message: 'Choose a valid event category.' });
    }
    try {
        eventRange(event);
    } catch (error) {
        return res.status(400).json({ message: error.message });
    }
    next();
}

app.post('/events', requireProfile, validateEvent, (req, res) => {
    const id = createEvent({ ...req.body, created_by: req.profile.id });
    res.status(201).json({ message: 'Event created', id: Number(id) });
});

app.put('/events/:id', requireProfile, validateEvent, (req, res) => {
    const id = Number(req.params.id);
    if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id < 1) {
        return res.status(400).json({ message: 'Enter a valid event ID.' });
    }
    const source = getEventSource(id);
    if (source && source !== 'local') {
        const provider = source === 'google' ? 'Google Calendar' : 'Apple Calendar';
        return res.status(403).json({ message: `Imported events are read-only. Edit them in ${provider}.` });
    }
    if (!updateEvent(id, req.body)) {
        return res.status(404).json({ message: 'Event not found.' });
    }
    res.json({ message: 'Event updated', id });
});

app.get('/events', (req, res) => {
    const events = getEvents();
    res.send(events);
});

app.listen(port, () => {
    console.log(`Server running at http://localhost:${port}`);
});