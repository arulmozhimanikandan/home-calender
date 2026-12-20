# Family calendar

Start the browser application with `node server.mjs`, then open
`http://localhost:3000`. Browser modules need a DOM; do not run `index.mjs`
directly in Node.

## Raspberry Pi full-screen app

Use **64-bit Raspberry Pi OS Desktop or Lite**, preferably on a Pi 4 or Pi 5.
Setup is for the primary OS user (UID 1000), not a root account. Chromium runs
as that user with its browser sandbox enabled.

1. Enable SSH and configure Wi-Fi/Ethernet using Raspberry Pi Imager or
   `raspi-config`, so you can maintain the Pi without leaving the calendar.
2. Copy this project, including its lockfile, to a permanent directory such as
   `~/family-calendar`. Do not copy the Mac's `node_modules`.
3. To retain existing events and connections, stop the old server before copying
   **both** `modules/family-calendar-data/calendar.sqlite` and `calendar.key`.
   Keep these files private. Alternatively, start fresh and reconnect calendars.
4. Put your Google configuration in a private `.env` on the Pi, if needed. The
   redirect URI remains `http://localhost:3000/settings/google/callback`.
5. From the project directory, run **one** setup command as your normal Pi user:

   ```sh
   # Raspberry Pi OS Desktop:
   bash scripts/install-raspberry-pi.sh desktop

   # Raspberry Pi OS Lite (no desktop required):
   bash scripts/install-raspberry-pi.sh lite
   ```

6. Reboot when setup finishes.

The installer installs Chromium and, on Lite, the small Cage Wayland compositor.
It reuses Node.js 22.13+ when available; otherwise it downloads Node.js 24 LTS
ARM64 from `nodejs.org`, verifies its SHA-256 checksum, and installs it privately
under your home directory. Debian's default Node.js can be too old for
`node:sqlite`. Initial installation needs internet access.

The backend runs automatically as `family-calendar.service`, restarts after
failures, and loads `.env` when present. Desktop uses a dedicated
`~/.config/autostart/family-calendar.desktop` entry. Lite adds a guarded Cage
startup to the active shell login file, only on local terminal `tty1`.
Both enable automatic login and disable screen blanking.

The browser waits for the local server before opening full-screen at
`http://localhost:3000`. Its separate, persistent browser profile is stored in
`~/.local/share/family-calendar/chromium`. The calendar and cached imports work
without internet; connecting and syncing Apple/Google still require internet.
Family PIN sessions still expire after one hour or a server restart.

For a manual Desktop preview, use `npm start` in one terminal and `npm run kiosk`
in another graphical terminal. For maintenance:

```sh
systemctl status family-calendar.service --no-pager
journalctl -u family-calendar.service -f
sudo systemctl restart family-calendar.service
```

On Desktop, Alt+F4 exits Chromium. On Lite, Ctrl+Alt+F2 opens another terminal;
the kiosk returns on Ctrl+Alt+F1. Do not launch multiple kiosk instances.
To stop automatic display launch, remove the dedicated Desktop autostart entry
or the marked Lite login-file block, then turn off auto-login in `raspi-config`.
Stop/disable the backend separately if needed. When changing setup modes, remove
the previous mode's display startup first. Keep the project at its installed
path; rerun setup if you move it.

These scripts target Raspberry Pi OS, not macOS. Hardware-specific display and
touchscreen behavior must be checked on the Pi.

## Calendar views

Choose **Week** or **Month** in the calendar toolbar. Both start on Sunday.
**Previous**, **Next**, and **Today** navigate the selected view; switching views
keeps the currently displayed date. The weekly timeline retains all 24 hours
and minute slots.

Buttons use at least 56-pixel touch targets. Previous/Next are 64-pixel circular
controls, with a centered date heading and a responsive navigation layout.
The light theme uses soft mint backgrounds, sage headers, teal accents, deep green text and controls, and clear
grid lines while preserving the event category colors.
The current profile appears in a readable sage badge beside the top-right
floating menu, with the member's chosen color on its border. Settings, profile
switching, adding members, and signing out are inside the menu. It closes after
an action, an outside click, or Escape. Dialog actions remain inside their dialogs.

Month view shows category-colored events, including all-day and overnight events,
and muted dates from adjoining months. Click a date or empty day to open the
existing popup, then choose start and end times. Click an event to view its
details. Local events remain editable when signed in; Apple and Google imports
remain read-only in both views.

## Apple Calendar

1. Sign in to your family profile, then open **Settings**.
2. Enter your Apple Account email and an
   [app-specific password](https://support.apple.com/en-us/102654).
   Never enter your main Apple password.
3. Connect iCloud, select calendars, and choose **Save selection and import**.
4. Use **Sync now** to refresh the saved selection manually.

Each profile has its own connection. Imported events are shared on the family
display and are read-only: edit originals in Apple Calendar. Imports include the
past 30 days and next 180 days, with timed events shown in the server's local time
zone. All-day end dates are exclusive. There is no automatic background sync.

Clearing the selection or disconnecting removes that profile's imported cache,
never the upstream Apple events or local family events. Failed imports retain the
previous cache. To refresh calendar discovery, disconnect and connect again.

Connect using localhost on the server device, or HTTPS. Remote plain-HTTP
connection requests are rejected. If deploying behind a local reverse proxy,
the proxy must enforce HTTPS.

Passwords are encrypted on the server, not stored in browser storage or returned
by the API. Back up **both** `modules/family-calendar-data/calendar.sqlite` and
`modules/family-calendar-data/calendar.key` together while the server is stopped.
The key is created on the first connection and is readable only by its owner.
Protect backups and the server account: encryption does not protect against
someone who can access both files. A lost key must be restored; the app will not
silently replace it for existing connections.

## Checks

Run `npm test`. Tests use temporary databases and mocked iCloud requests, not a
live account. Google authentication still requires verification with your account.

## Google Calendar

Use an OAuth client of type **Web application** in your Google Cloud project.
Enable the **Google Calendar API** and add this exact authorized redirect URI:

```text
http://localhost:3000/settings/google/callback
```

Keep the client ID and secret on the server. For example, create a private `.env`
file locally (never commit it), with your own values:

```text
GOOGLE_CLIENT_ID=your-client-id
GOOGLE_CLIENT_SECRET=your-client-secret
GOOGLE_REDIRECT_URI=http://localhost:3000/settings/google/callback
```

Protect that file with `chmod 600 .env`, stop the running server, and restart:

```sh
node --env-file=.env server.mjs
```

Open **http://localhost:3000** (not a different hostname), sign in to your family
profile, then choose **Settings > Connect Google Calendar**. Complete Google's
consent screen in your browser. On return, select calendars and choose **Save
selection and import**. **Sync now** refreshes the saved selection manually.

If the OAuth app is in Testing mode, add your Google account as a test user.
Google refresh tokens for apps in Testing mode can expire after seven days;
reconnect if access expires. A production deployment may require Google's consent
screen configuration and verification. For non-localhost use, configure an HTTPS
redirect URI and register that same URI in Google Cloud.

Google imports follow the same read-only, shared-display, date-window and backup
rules as Apple imports. Refresh tokens are encrypted with the same `calendar.key`.
Each member's Google connection is independent of their Apple connection.
Disconnecting removes only that member's Google imports and local connection.
It does not revoke Google's upstream grant; you can remove that grant in your
[Google Account connections](https://myaccount.google.com/connections).
