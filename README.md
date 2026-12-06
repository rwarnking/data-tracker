# Daymark — Personal Data Tracker

**Version: v0.3.0a**

Daymark is a privacy-oriented personal tracker. It runs in the browser and
stores its working copy locally, with no application server.

## Features

- Create timestamp, timerange, and numeric trackers.
- Record events now or manually, pause/resume timer sessions, and review local
  event history.
- Store the working copy in browser IndexedDB and continue working offline.
- Set an IANA timezone for interpreting and displaying dates.
- Encrypt database exports with browser-native AES-256-GCM and PBKDF2
  passphrase derivation.
- Optionally remember an encryption passphrase in this browser profile.

The encrypted database format protects exported metadata and per-tracker files.
The local IndexedDB working copy is **not encrypted**. A remembered passphrase
is stored in browser LocalStorage and is accessible to someone with access to
that browser profile. GitHub synchronization and analysis visualizations are
not implemented yet.

## Development

Requires Node.js 20 or later.

```sh
npm ci
npm run dev
npm test
npm run build
```

## Documentation

- [Project specification](docs/specification.md)
- [Contributing](docs/CONTRIBUTING.md)
- [v0.3.0a changelog](changelog/v0.3.0a.md)

## License

Distributed under the [MIT License](LICENSE).
