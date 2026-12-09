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
- Store data in browser IndexedDB and work offline.
- Set an IANA timezone.
- Encrypt database exports with browser-native AES-256-GCM and PBKDF2.

The local IndexedDB working copy is **not encrypted**. GitHub synchronization
and analysis visualizations are not implemented yet.

## Usage

Start the app with `npm run dev`, then open the local URL shown in the terminal.
Create a tracker and record events from the Tracking view; use History to review
or edit pending events. Settings lets you change the timezone and manage an
optional encryption passphrase.

## Development

### Dependencies

- Node.js 20 or later
- npm

```sh
npm ci
npm run dev
npm test
npm run build
```

## License

Distributed under the [MIT License](LICENSE).
