# Daymark — Personal Data Tracker

[![CI](https://img.shields.io/github/actions/workflow/status/rwarnking/data-tracker/ci.yml?label=CI&logo=github&style=for-the-badge)](https://github.com/rwarnking/data-tracker/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/rwarnking/data-tracker?label=Latest%20release&style=for-the-badge)](https://github.com/rwarnking/data-tracker/releases/latest)
[![License](https://img.shields.io/github/license/rwarnking/data-tracker?style=for-the-badge)](LICENSE)

## Table of Contents

- [Description](#description)
- [Features](#features)
- [Usage](#usage)
- [Development](#development)
  - [Dependencies](#dependencies)
- [License](#license)

## Description

Daymark is a privacy-oriented personal tracker that runs in the browser and
stores its working copy locally, with no application server.

## Features

- Create timestamp, timerange, and numeric trackers.
- Record events now or manually, pause/resume timers, and review event history.
- Explore local history in a filterable table, timezone-aware calendar, bar chart, or multi-tracker line chart.
- Store data in browser IndexedDB and work offline.
- Persist updates atomically across open tabs; reload another tab to see newer data.
- Set an IANA timezone and choose a 12-hour, 24-hour, or system-default clock.
- Encrypt GitHub database files with browser-native AES-256-GCM and PBKDF2.
- Configure multiple GitHub repositories, merge remote updates, and commit changes manually.
- Automatically commit pending changes weekly while the app is open; failed attempts remain pending for retry.
- Import validated JSON or plain-text data, and export plaintext JSON or analysis graphics as SVG.
- Transfer GitHub database connection details between devices using a QR code.
- Preserve pending changes across failures, including event-ID collisions and remote branch races.

GitHub repositories contain only encrypted database files; the local IndexedDB
working copy is **not encrypted**. The app has no backend and never creates
GitHub repositories for you.

## Usage

Start the app with `npm run dev`, then open the local URL shown in the terminal.
Create a tracker and record events from the Tracking view. History provides a
filterable event table, a monthly calendar, bar charts, and daily line charts;
pending events can be edited or deleted. Calendar colors use the all-time maximum
daily magnitude for the selected metric. Timeranges count on every day active.
Bar averages are averages of daily totals, including days without events. Line
charts share one axis for trackers of the selected type, even if numeric units
differ. Calendar days and bar periods can be selected to inspect their events.
Settings lets you change
the timezone and clock format, choose between Local only and configured GitHub databases, edit
saved credentials, and add another repository with a fine-grained token and encryption passphrase. Each
GitHub repository is a separate database; adding one does not replace Local only.
The clock format is saved locally per database and is not synced or exported.
Browser-native time entry controls continue to follow the browser's locale.
The token needs Contents read/write access to that repository. The repository
must be empty for a new database, or contain an existing database
at `main/database.enc`. Avoid changing the repository during initialization:
GitHub cannot atomically verify it remains empty while creating the first file.
Use **Commit now** in Settings to publish pending changes; a weekly
commit is attempted automatically while the app is open, with manual commits
also available. Branch races are refreshed and retried once; failed commits
remain pending and are retried after two hours while the app stays open.
Remembering a token or passphrase is optional and stores it in the browser profile.
The repository URL is saved after a successful connection; select **Remember this
GitHub token on this device** to save the token as well.
Saved repository URLs cannot be edited; add a separate database for another
repository. In the database editor, **Show database QR** displays the repository
URL, token, and encryption passphrase together after confirmation. Anyone who
scans or photographs it can access the database, so share it only in private.
Use **Scan database QR** on the other device to fill the connection fields;
camera access requires HTTPS or localhost and permission. Scanning does not
connect or remember credentials until you explicitly choose to do so.
Settings also provides guarded data export and preview-based import. The
application shell can be reopened offline after its first successful load;
GitHub operations still require a network connection.

To create a fine-grained GitHub token:

1. In GitHub, open **Settings → Developer settings → Personal access tokens →
   Fine-grained tokens**, then select **Generate new token**.
2. Select the repository owner, set an expiration, and grant access only to the
   repository you want to use.
3. Under **Repository permissions**, set **Contents** to **Read and write**.
   Generate the token and enter it in Daymark Settings with the repository URL.

An organization may need to approve the token. Treat it like a password; avoid
remembering it on a shared device.

## Development

### Dependencies

- Node.js 20 or later
- npm

```sh
npm ci
npm run dev
npm run lint:typescript
npm run lint:vue
npm test
npm run build
```

## License

Distributed under the [MIT License](LICENSE).
