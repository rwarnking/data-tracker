# Daymark — Personal Data Tracker

**Version: v0.2.0a**

Daymark is a privacy-oriented personal tracker. It runs in the browser and
stores its working copy locally, with no application server.

## Features

- Create timestamp, timerange, and numeric trackers.
- Record events now or manually, and pause/resume timer sessions.
- Review event history and edit or delete pending local events.
- Keep the working copy in browser IndexedDB and continue working offline.
- Set an IANA timezone for interpreting and displaying dates.

The core data model validates and serializes tracker/event data with stable
IDs, revision tracking, and timezone-aware date handling. Analysis,
visualizations, encryption, and GitHub synchronization are not included yet.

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
- [v0.2.0a changelog](changelog/v0.2.0a.md)

## License

Distributed under the [MIT License](LICENSE).
