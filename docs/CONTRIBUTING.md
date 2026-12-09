# Contributing

Bug reports, feature suggestions, documentation improvements, and code
contributions are welcome. For substantial changes, open an issue first to
discuss the intended behavior.

## Development

1. Install Node.js 20 or later.
2. Run `npm ci`.
3. Start the app with `npm run dev`.
4. Before opening a pull request, run `npm test` and `npm run build`.

Pull requests should describe the change and its user-visible impact. Keep
changes focused, add tests for new behavior, and ensure the CI checks pass.

## Commits

Use concise imperative commit subjects, such as `Fix timer pause handling`.

## Releases

A commit pushed to `main` whose subject starts with `Major` creates the next
major alpha release after lint and tests pass. Add release notes at
`changelogs/v<major>.0.0a.md`; the release includes a ZIP of the built static
site.

## Project conduct

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).
