# Contributing

Bug reports, feature requests and pull requests are welcome.

## Reporting issues

Open an issue at <https://github.com/itu-biai/viz-toolbox/issues> with the
browser and version, the file format involved and the steps that reproduce
the problem. Do not attach images that contain patient information. A
synthetic image or an exported workspace JSON without source files is usually
enough.

## Development setup

Requirements: Hugo Extended v0.100.0+, Deno 2 and, for the Python package,
Python 3.10+.

```bash
make dev           # Dev server at http://localhost:1313
make python-env    # Python environment in ~/.cache/viz-toolbox/venv
```

Keep the Python environment outside the repository; a `.venv` inside it stops
the Hugo build.

## Before opening a pull request

```bash
make check         # Formatting, lint and Deno tests
npm ci
npx playwright install chromium
make test-browser  # Production build and Playwright tests
make test-python   # Python package tests
```

Metric changes must keep the browser and Python implementations in agreement.
Regenerate fixtures with `make parity` when a change is intentional and
explain the difference in the pull request. Document user-visible changes in
the README or the relevant guide under `docs/`.

## License

By contributing, you agree that your contributions are licensed under the
[MIT license](LICENSE).
