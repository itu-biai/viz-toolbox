# viz-toolbox

[![Tests](https://github.com/itu-biai/viz-toolbox/actions/workflows/test.yml/badge.svg)](https://github.com/itu-biai/viz-toolbox/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A browser workspace for native-pixel image quality analysis, built with Hugo.
Try it at [viz.biailab.com](https://viz.biailab.com/). Files are processed in
your browser and never uploaded.

https://github.com/user-attachments/assets/89fbe7ae-ce65-4722-9c82-f2c00706553c

The video (2:22) walks through the workspace with its bundled example images.

## Version 0.5.0

- Edit ROI coordinates, undo selection changes or open a private session.
- Compare images with a split slider or blink, link DICOM slice indices and
  compose labelled 300 DPI figures with insets and physical scale bars.
- Measure statistics under an imported mask. Export scalar measurements
  across DICOM slices or run `viz-toolbox run --all-frames` for case summaries
  and paired differences with bootstrap intervals.
- Estimate straight-edge MTF and circular insert TTF with [method notes](content/methods.md).
- Review [external agreement](validation/external.md) on a fixed public CT subset.

## Quick Start

```bash
make dev     # Start dev server at http://localhost:1313
make build   # Build static site to public/
make test    # Compare metrics with fixed Python references
```

**Requirements:** Hugo Extended v0.100.0+ (`brew install hugo`)

The tests use Deno. To regenerate the reference fixtures, install
`tests/requirements.txt` into a Python environment and run
`python tests/generate_reference.py` and
`python tests/generate_decoder_fixtures.py`. Expected PSNR and SSIM values come from
scikit-image. CNR, SNR, CV, error statistics and NPS reference values come
from NumPy. Decoder fixtures are checked against Pillow, tifffile and pydicom.
Tests accept a relative error of 1e-5, with an absolute floor of 1e-5 for
values near zero.

For full-size example agreement against Python references, run `make validate`
with the Python requirements installed. The generated [validation report](validation/report.md)
and [protocol](validation/README.md) distinguish this check from a public CT
dataset study.

## Python companion

The `viz-toolbox` Python package in `src/` replays workspaces exported from the
browser and runs the same analyses over a cohort:

```bash
make python-env       # ~/.cache/viz-toolbox/venv with the package, DICOM and test extras
viz-toolbox replay study.workspace.json --images ./images
viz-toolbox run protocol.json --cases ./cohort --output ./results
make test-python
```

Keep the environment outside the repository: a `.venv` inside it stops the
Hugo build. When using `uv run` or `uv sync` directly, set
`UV_PROJECT_ENVIRONMENT=~/.cache/viz-toolbox/venv`.

See the [Python guide](docs/python.md) and the shared
[workspace and protocol format](docs/protocol.md). The browser and Python
implementations are independent and are checked against each other with
`tests/fixtures/parity`.

## Workspace

The site is one workspace at `/`. Load images once, draw named selections and
open any combination of analyses as panels. Panels recompute in a worker when
a shared selection changes. Workspaces export to JSON, reopen in the browser,
travel as share links, replay in Python and convert to cohort protocols. See
the [workspace guide](docs/workspace.md).

Analyses:

- **PSNR / SSIM** against a reference, over the whole image or a selection
- **Local SSIM maps** with a shared color scale, lowest-window marker, lower-tail
  statistics and per-window CSV export, over the whole image or an area selection
- **ROI contrast**: CNR, SNR, CV and NSD from signal and background selections
- **Histogram and statistics** of the value or of one colour channel, with
  percent, hidden low bins and log display
- **Line profile** with thickness averaging, min-max normalization and
  subtraction of one image's profile
- **Noise power spectrum** with physical pixel spacing, several ROIs and
  image pooling. See the [method notes](docs/nps.md).
- **Difference** maps (absolute, squared or signed) with colour maps and a
  colour bar
- **Zoom** crops of one region across every image
- **ROI robustness**: moves a shared rectangle ROI by every shift up to a
  radius and reports the smallest shift that reverses which of two images
  scores better (mean SSIM, PSNR or worst 5% local SSIM), with both margins,
  a margin map and the reversing ROI as a new selection. Without an ROI it
  scans a grid of ROIs chosen from the reference only.

The viewer shows one image or all of them side by side with linked zoom and
pan, and a lens (`Z`) that magnifies the same point on every image. The former
single-tool URLs (`/roi/`, `/cnr/`, `/profile/`, `/zoom/`, `/diff/`,
`/histogram/`, `/nps/`, `/workspace/`) redirect to the workspace.

## Features

- Up to 32 images and 1 GB of decoded pixels per workspace
- Drag-and-drop file support
- Native value loading for 16-bit PNG, uncompressed 16-bit and float32 TIFF,
  and monochrome DICOM: single files, multi-file series, multiframe and
  enhanced multiframe objects
- DICOM rescale with units only when the file states them (HU for CT), pixel
  padding excluded as NaN, pixel spacing metadata and CT display window presets
- PSNR and SSIM data range selection from the reference, image pair or user
- CSV export of every table and 300 DPI PNG figures of every panel and the
  viewer
- Workspace JSON export and import with source hashes, share links and methods
  paragraphs. See the [sharing guide](docs/sessions.md).

Files are decoded and analyzed in the browser. The browser reads DICOM in
Implicit and Explicit VR Little Endian, Explicit VR Big Endian, Deflated
Explicit VR Little Endian, RLE Lossless and JPEG Lossless (process 14, any
predictor). Lossy JPEG, JPEG-LS and JPEG 2000 report which transfer syntax is
unsupported; the Python package decodes them through pylibjpeg. Compressed
TIFF reports an unsupported format error. See the [DICOM notes](docs/dicom.md).

## Structure

```
├── config.toml          # Hugo config
├── layouts/             # HTML templates (index.html is the workspace)
├── content/             # Home front matter, methods and sharing pages
├── assets/
│   ├── css/main.css     # Styles
│   └── js/              # Workspace, analysis core, decoders and figures
├── src/viz_toolbox/     # Python companion package
└── static/              # Icon and example images
```

## Deployment

Build command: `make build` (or set `HUGO_BUILD_REVISION` to the current Git hash
when invoking Hugo directly)
Publish directory: `public`

Compatible with GitHub Pages, Netlify, Vercel, or any static host.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). This project follows the
[Contributor Covenant](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)

## Citation

See [CITATION.cff](CITATION.cff) for the current software citation metadata.
