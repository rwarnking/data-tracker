# Daymark — Personal Data Tracker

**Version: v0.1.0a**

Daymark is a privacy-oriented personal tracker. This initial alpha establishes
the application's core data model and date/time utilities.

## Phase 1 features

- Typed timestamp, timerange, and numeric trackers and events with stable IDs.
- Timer sessions with pause/resume segments.
- Validation and deterministic database serialization/deserialization.
- Pending event edits and deletions with revision tracking.
- UTC storage and IANA timezone-aware date/time conversion, including daylight
  saving transitions.

This phase provides the Vue, TypeScript, and Vite project foundation. Local
application workflows, persistence, encryption, and GitHub synchronization are
not part of this release.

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
- [v0.1.0a changelog](changelog/v0.1.0a.md)

## License

Distributed under the [MIT License](LICENSE).
