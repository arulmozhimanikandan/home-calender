# Family calendar

Start the browser application with `node server.mjs`, then open
`http://localhost:3000`. Browser modules need a DOM; do not run `index.mjs`
directly in Node.

## Minified build and release package

From the source project, install build dependencies and create a browser build:

```sh
npm ci
npm run build
npm start
```

The build bundles all browser modules into a minified `dist/index.mjs`, minifies
`dist/style.css`, and copies the application HTML. Restarting the server selects
the complete build automatically. Without `dist`, the original source frontend
still works. An incomplete build is reported as an error instead of silently
falling back. No source maps are shipped. Backend modules remain unchanged so
SQLite paths, encrypted credentials, and provider integrations retain their
behavior.

Create a deployable archive with:

```sh
npm run package
```

This builds the frontend and creates `release/family-calendar-<version>.tar.gz`.
It includes the minified frontend, required application source modules, setup
scripts, and locked dependencies' manifest. It does **not** include `.env`,
SQLite data, encryption keys, `node_modules`, test files, or unrelated files.
The release manifest omits the test command because tests belong to the source
checkout. Build dependencies are development-only and are not installed by the
Pi setup.

Extract the archive on the Pi, enter the extracted directory, add your private
`.env` and existing calendar data separately, then run the Desktop or Lite
installer below. The prebuilt frontend does not need compiling on the Pi.
For development against unbundled frontend files, remove only the generated
`dist/index.html`, `dist/index.mjs`, and `dist/style.css`, then remove the empty
`dist` directory and restart the server.

Packaging alone does not publish an update. The maintenance updater below
accepts only signed releases published to the configured repository.

## Signed online updates

The update source is the public GitHub repository
[`arulmozhimanikandan/home-calender`](https://github.com/arulmozhimanikandan/home-calender).
No GitHub token is stored on the Pi. Any signed-in family member can open
**Menu → Settings → App updates**, check for a release, and confirm installation.
Terminal commands remain available for maintenance.

### One-time release signing setup

On the trusted release-building computer, generate an Ed25519 key **outside the
project directory** and keep the private key backed up securely:

```sh
umask 077
mkdir -p "$HOME/.config/family-calendar-signing"
openssl genpkey -algorithm ED25519 \
  -out "$HOME/.config/family-calendar-signing/release-private.pem"
openssl pkey -in "$HOME/.config/family-calendar-signing/release-private.pem" \
  -pubout -out "$HOME/.config/family-calendar-signing/release-public.pem"
```

Transfer only the **public** key to each Pi through a trusted channel, then
install it as `~/.config/family-calendar/release-public.pem`. Create that
directory with mode 700 and the key file with mode 600. Never fetch a replacement
trust key from a release or publish the private key. Key rotation currently
requires another trusted manual public-key installation.

Install this updater-enabled application on the Pi manually once and **rerun the
Desktop or Lite installer below** to enable in-app installation. This installs
an independent, non-root `family-calendar-update.service` and a request-file
watcher, `family-calendar-update.path`. A narrowly scoped polkit rule lets the
primary Pi user start/stop only `family-calendar.service`; no sudoers rule or
root update worker is installed. Older versions without the
updater and `/health` endpoint must be bootstrapped this way. The Node runtime
must remain outside the application directory, as with the Pi installer. If the
installer installed a private Node runtime, put its `bin` directory on your
terminal's `PATH` before running the maintenance commands.

### Publish a version

In the source checkout, after testing your changes:

```sh
npm version patch --no-git-tag-version
npm run package
npm run release:sign -- "$HOME/.config/family-calendar-signing/release-private.pem"
```

Create a **stable**, non-draft GitHub Release tagged `v<version>` and upload
these three files from the generated release output:

- The versioned `family-calendar-<version>.tar.gz` archive.
- `release-manifest.json`.
- `release-manifest.sig` (binary Ed25519 signature).

The signed manifest binds the version, repository, archive name, SHA-256, and
byte count. Release tags and archive package versions must agree. Update checks
use GitHub's latest stable release; prereleases and downgrades are not supported.
No release or signing key is published automatically by these scripts.

### Update the Pi

On the calendar, sign in, open **Menu → Settings → App updates**, and select
**Check for updates**. If a newer signed release is available, choose
**Install update**, review the version, then **Install now**. Cancel does not
queue an installation. Checks and downloads require internet; local calendar
data and cached imports remain available if a check fails offline.

The independent worker continues when the backend stops or its directory is
replaced. A progress banner waits through temporary disconnections, and the same
browser tab resumes progress after reload using a private job token. When the
update finishes, reload the calendar and sign in again. Other tabs can see that
an update is pending in Settings. Do not turn off the Pi during installation.
Without the trusted public key, checks stay disabled; without the updated Pi
installer, only checks and the terminal installation method are available.

Alternatively, from the installed application directory, as the primary Pi user,
**not root**:

```sh
npm run update:check
npm run update:install -- --yes
```

The terminal install command requires sudo permission for the existing
`family-calendar.service`; no passwordless sudo rule is added. A working
internet connection and an accurate OS clock for HTTPS are required. The
app-only offline clock cannot correct TLS certificate checks.

The updater verifies the release signature against the separately installed
public key, verifies the archive checksum and size, rejects unsafe archives,
extracts to a private sibling directory, and installs locked production
dependencies with lifecycle scripts disabled **before stopping the calendar**.
If download, verification, or dependency preparation fails, the running app
stays untouched.

During installation it:

1. Shows maintenance responses and stops the server.
2. Copies `.env` and the complete calendar data directory, including SQLite
   sidecars and the encryption key, into the staged installation.
3. Retains the entire previous installation as a private backup and switches
   the application directory at the same installed path.
4. Starts the new server and checks its versioned `/health` endpoint.
5. Reopens access on success, or restores the previous application **and its
   original data** if the new version fails.

Do not edit events during maintenance or run a second manually started server
against the same database. Sessions are lost on service restart. Reload the
full-screen browser after success; it is not forcibly restarted.

The updater prints its private recovery directory before switching. Backups
contain credentials and remain on disk; manage their storage and retention
manually. Do not copy them into a public release or restore an old database over
newer user activity.

For in-app installation logs and the recovery-directory path, use:

```sh
journalctl -u family-calendar-update.service --no-pager
systemctl status family-calendar-update.path --no-pager
```

### Interrupted updates

An update lock prevents concurrent installations. After a power loss or killed
updater, inspect the service and printed recovery directory, then run:

```sh
node scripts/update.mjs recover --yes
```

Recovery refuses while the recorded updater PID still exists. Before a recorded
commit it restores the prior installation/data; after commit it checks the new
version and clears its maintenance marker. Retained recovery files are not
silently deleted.

If interruption happened between directory renames and the application path is
missing, run the retained updater from the printed recovery directory:

```sh
node /path/to/recovery/previous-installation/scripts/update.mjs recover \
  --app-dir /absolute/original/application/path --yes
```

Do not remove a stale update lock without inspecting its recovery state.
After a worker is killed or power is lost, a queued request may also remain at
`~/.local/state/family-calendar/update-request.json`. Stop the path watcher and
worker before manual recovery, inspect their logs and the update lock, and
complete recovery before removing that specific stale request. Re-enable the
path watcher afterwards. Never delete the lock or request while an update runs.
Recovery is a maintenance action, not an unattended power-loss guarantee; test
the upgrade procedure on your actual Pi before relying on remote updates.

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

On Raspberry Pi OS using Wayfire, Chromium can sometimes open as a thin strip
instead of filling the display. The kiosk launcher requests both maximized and
fullscreen startup to work around this. If an older launcher has this problem,
update `scripts/start-kiosk.sh`, close the old kiosk window, and launch it again.

### Desktop kiosk supervision and owner maintenance

After deploying the new source or release package, restart the calendar service
so it loads the maintenance endpoint. From the project directory on the Pi,
set a separate six-digit owner PIN privately, then enable supervision:

```sh
bash scripts/set-kiosk-pin.sh
bash scripts/enable-kiosk-supervision.sh
```

Enter the PIN twice at the Pi terminal; it is not shown and is never a command
argument. There is no default PIN. The salted hash is stored in the private
`~/.config/family-calendar/kiosk-owner.json`, separately from family profiles.
Keep that file out of releases and backups accessible to others. Setup refuses to
overwrite an existing PIN. If the PIN must be reset, use trusted SSH or local
OS access to move that specific file to a secure backup and run PIN setup again.

The second command updates the dedicated Desktop autostart entry and keeps its
previous version as `family-calendar.desktop.before-supervision`. Close the old
kiosk and log in again or reboot to start supervision. If the browser closes,
the supervisor reopens it. To enter maintenance on the Pi keyboard, press
**Ctrl+Alt+Shift+K**, enter the owner PIN, and submit. The kiosk closes and
reopens after five minutes. Incorrect PINs are rate-limited; the counter resets
when the backend restarts. The maintenance endpoint accepts requests only from
the Pi itself. SSH remains available.

This is **best-effort convenience, not a secure lock**. The regular Wayfire
desktop, system shortcuts, virtual terminals, OS accounts, shutdown, and physical
access are outside the browser's control. Someone with access to the Pi user
account can bypass the PIN; the desktop is accessible to anyone during the
five-minute maintenance period. Use a dedicated locked-down OS session and
physical security if a security boundary is required. This supervision setup is
for Raspberry Pi OS Desktop; the existing Lite/Cage startup is unchanged.

To disable supervision, restore the saved Desktop entry or rerun the Desktop
installer after removing the supervision environment setting from that entry.
Do not delete the calendar database or the owner PIN to disable supervision.

### Quiet Family Calendar boot splash

On 64-bit Raspberry Pi OS, with SSH and SD-card boot-partition recovery available,
the optional setup below installs a text-based Plymouth theme and adds `quiet`
and `splash` to the existing kernel command line:

```sh
bash scripts/setup-boot-splash.sh
```

This installs Raspberry Pi OS packages and rebuilds initramfs; it needs internet.
It preserves the original boot arguments in
`/boot/firmware/cmdline.txt.family-calendar-backup` and the previous theme name
in the adjacent `.family-calendar-theme-backup` file. On systems using the
older `/boot/cmdline.txt`, the script reports the corresponding backup path.
Conflicting or unusual boot arguments are rejected rather than overwritten.
If setup fails after making changes, it attempts to restore the previous command
line and Plymouth theme; check any reported recovery errors before rebooting.

To restore on a Pi using `/boot/firmware`, copy the command-line backup back and
reapply the theme named in the theme backup:

```sh
sudo cp /boot/firmware/cmdline.txt.family-calendar-backup /boot/firmware/cmdline.txt
cat /boot/firmware/cmdline.txt.family-calendar-theme-backup
sudo plymouth-set-default-theme -R PREVIOUS_THEME
```

Replace `PREVIOUS_THEME` with the displayed name. This Plymouth splash does not
replace earlier firmware images and may not hide every diagnostic or shutdown
message. Important errors and boot prompts may still appear. Test the splash,
recovery steps, and keyboard maintenance on the actual Pi before relying on them.

### Pi error: no such built-in module `node:sqlite`

`node:sqlite` is built into supported Node.js versions; installing an npm SQLite
package does not fix this error. Check the runtime used by your terminal:

```sh
node --version
node -e "require('node:sqlite'); console.log('SQLite available')"
```

Rerun the Desktop or Lite installer above if Node is older than 22.13. It installs
a compatible private runtime when needed and points the systemd service at it.
Your terminal's plain `node` command may still select the old system runtime.
Reboot and let the configured service start the calendar, or put the installed
private runtime's `bin` directory on `PATH` before starting it manually.

### Pi error: service has a bad unit file setting

If the logs show `WorkingDirectory= path is not absolute: "/home/..."`, an older
installer wrote literal quotes around a systemd path setting. Copy the corrected
installer to the Pi and rerun it in the same Desktop or Lite mode. It regenerates
the server, update worker, and request watcher definitions, validates them with
`systemd-analyze verify`, and restarts the server.

For an immediate server-only repair, edit
`/etc/systemd/system/family-calendar.service` and remove the surrounding quotes
from the `WorkingDirectory=` value. Keep the absolute application path and any
spaces unchanged. Do **not** remove quotes from `ExecStart=` arguments. Then run:

```sh
sudo systemctl daemon-reload
sudo systemctl restart family-calendar.service
systemctl status family-calendar.service --no-pager
```

No reboot is required for this repair. Rerun the corrected installer afterwards
to fix the update worker and watcher as well.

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

## Starting and staying offline

The local Node server, browser assets, SQLite profiles/PINs, and event
create/edit operations require no internet after installation. Keep the server
running on the Pi; this is not a service-worker app that runs without its local
backend. The initial software installation still requires internet.

On startup the server makes a short HTTPS connectivity probe to
`www.gstatic.com/generate_204` (no calendar or account data is sent). If it
cannot reach that endpoint, the app asks for the current **date and time**
before opening the calendar. A blocked endpoint or incorrect device clock can
also make this check report offline.

The entered clock applies only to the current browser page, advances while the
app runs, and drives Today, date highlights, and the 07:00 alert. It does not
change the Raspberry Pi system clock, timezone, authentication timers, or
provider import windows. Set the Pi's local timezone during setup. On reload,
an offline startup asks again. **Menu > Date and time** lets you correct the app
clock or return to the device clock. Reconnecting does not silently replace a
manually confirmed clock; switch back after the OS has synchronized its time.

Connectivity is checked every minute and on browser network/visibility changes.
Losing internet mid-session does not interrupt the calendar or open a clock
prompt. Local saves and sign-in still work, and previously imported Apple/Google
events remain visible. Provider connect/sync needs internet and reports failures;
failed syncs retain cached imports. Offline mode does not extend the cached
import date window or sync automatically when connectivity returns.

If the local server itself cannot be reached, the status reports that separately;
start/restart it to restore local operations. Internet availability does not
guarantee that either calendar provider is reachable. A Pi with an incorrect
system clock may also need OS time correction before HTTPS sync/OAuth works.

## Morning main-event alert

From **07:00 in the device's local time**, a large, steady-highlight card shows
today's earliest event above the calendar. Local, Apple, and Google events are
included. All-day events count from midnight; events continuing into today are
also eligible. Events ending exactly at today's midnight are excluded.

The alert remains visible even after the event time passes, until **Dismiss**
is pressed. Dismissal applies to today and is remembered only while this page
stays open: reloading or restarting shows the alert again after 07:00.
At midnight the old alert clears, and the new day's alert becomes eligible at
07:00. No alert is shown when today has no events.

The page checks the clock every minute and when returning to the foreground.
Successful event saves or calendar imports also refresh its choice. It always
uses the actual current day, regardless of which week/month you are viewing.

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
