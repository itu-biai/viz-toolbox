# Workspace and protocol format

The browser workspace and the Python package exchange two JSON documents. They
share the format, not an implementation. Each runtime computes the numbers
independently and the test suites compare them.

- A **workspace** (`schema/workspace.schema.json`) records one exact case: the
  images with their hashes, named selections, analyses with their bindings and
  parameters, and the numeric results. It can be exported from the browser,
  replayed in Python, and reopened in the browser.
- A **protocol** (`schema/protocol.schema.json`) is a reusable recipe. Its
  images are roles, bound to files for each case, and its selections may be
  expressed relative to each case's geometry. Running a protocol on a case
  produces a workspace.

Both documents carry `schemaVersion: 1`. A reader rejects a version it does not
know. Adding optional fields does not change the version. Renaming, removing or
changing the meaning of a field does.

## Images

Pixel data are two-dimensional arrays of 32-bit floats indexed as `[row,
column]`, with row 0 at the top. A browser image is converted to BT.709
luminance (`0.2126 R + 0.7152 G + 0.0722 B`). Integer and float files keep their
native values. DICOM values are rescaled with slope and intercept. Pixels equal
to the DICOM Pixel Padding Value, or inside its range, become NaN.

`unit` is the unit of the decoded values. It is `HU` only when the DICOM object
states it (Rescale Type `HU`, or a CT image without a Rescale Type). It is
`null` when unknown. `pixelSpacing` is in millimetres: `row` is the distance
between adjacent rows and `column` the distance between adjacent columns.
`valueOffset`, default 0, is added to every decoded value of a single-channel
image before analysis, for example -32768 when signed values such as HU are
stored as unsigned 16-bit. A protocol role can carry it too.

An image is identified by the SHA-256 of its file bytes. For a DICOM series
the identity is the SHA-256 of the newline-joined file hashes in series order,
and each file is listed in `sources`. `frame` selects one slice of a series or
multiframe object. Replaying a workspace rejects any file whose hash differs.

Series order: by the projection of Image Position (Patient) on the slice normal
from Image Orientation (Patient), then by Instance Number, then by file name.
Files without a position are ordered by Instance Number, then name.

## Coordinates and selections

Coordinates are continuous and in native pixels. Pixel `(i, j)` covers
`[i, i + 1) × [j, j + 1)` and its centre is `(i + 0.5, j + 0.5)`, where `i` is
the column and `j` the row. Area selections include a pixel when its centre is
inside the shape:

| Shape | Fields | Membership of centre `(px, py)` |
| --- | --- | --- |
| `rect` | `x, y, w, h` | `x <= px < x + w` and `y <= py < y + h` |
| `ellipse` | `x, y, w, h` | `((px - cx) / a)² + ((py - cy) / b)² <= 1`, `a = w / 2`, `b = h / 2`, centre at `x + a, y + b` |
| `polygon` | `points` | even-odd ray crossing rule |
| `line` | `x0, y0, x1, y1`, optional `thickness` | not an area |

A line profile has `round(length) + 1` samples evenly spaced from the first
point to the second, and at least two. Each sample is bilinearly interpolated
between pixel centres, clamped at the image border. A thickness `t` averages
`t` parallel samples, one pixel apart, centred on the line.

Selections in a protocol may set `units`. `pixel` is the default. `fraction`
multiplies x-coordinates and widths by the image width and y-coordinates and
heights by its height. `mm` measures from the image centre using the pixel
spacing of the role named in `relativeTo`.

## Analyses

Each analysis names its `images`, an optional `reference`, selection bindings
by role and its `parameters`. Missing parameters take the defaults below.
Every image in an analysis, and the reference, must have the same dimensions
and pixel spacing. Otherwise the analysis is invalid. No implicit resampling
takes place.

| Type | Selection roles | Parameters and defaults | Per-image results |
| --- | --- | --- | --- |
| `quality` | `roi` optional | `dataRange: {mode: "reference"}`, `winSize: 7`, `K1: 0.01`, `K2: 0.03` | `psnr`, `ssim`, `roiPsnr`, `roiSsim`, `dataRange` |
| `local-quality` | `roi` optional | `dataRange: {mode: "reference"}`, `winSize: 7`, `K1: 0.01`, `K2: 0.03`, `threshold: 0.8` | `mean`, `std`, `min`, `max`, `p05`, `lowerTailMean`, `belowThresholdPercent`, `n`, `worstX`, `worstY`, `dataRange` |
| `contrast` | `signal`, `background` | none | `cnr`, `snr`, `cv`, `nsd`, `muS`, `muB`, `sigS`, `sigB`, `nSignal`, `nBackground` |
| `statistics` | `roi` optional | `bins: 64`, `range: {mode: "shared"}`, `channel: "value"` (or `red`, `green`, `blue`) | `n`, `mean`, `std`, `min`, `max`, `counts`, `edges` |
| `profile` | `line` | `thickness: 1` | `values`; shared `axis.distancePx`, `axis.distanceMm` |
| `nps` | `rois` (list) | `size: 32`, `detrend: "mean"`, `hann: false`, `pool: false`, `pixelSpacing: null`, `frequencyUnit: "mm"` | `nps`, `frequency`, `roiVariance`, `integratedVariance`, `noiseMagnitude`, `peakFrequency`, `averageFrequency`, `roiCount` |
| `difference` | `roi` optional | `mode: "absolute"` (or `squared`, `signed`), `gain: 1`, `colormap: "magma"` (display only) | `mae`, `rmse`, `maxErr`, `meanSigned`, `n` |
| `zoom` | `region` | `factor: 4` (display only) | none |
| `roi-robustness` | `roi` optional (rectangle); none scans a grid | `metric: "ssim"` (or `psnr`, `ssim-lower-tail`), `dataRange: {mode: "reference"}`, `winSize: 7`, `K1: 0.01`, `K2: 0.03`, `radius: 8`, `tolerance: 1e-6`, `guardBand: null`, `grid: {side: 64, stride: 32, maxAnchors: 8, minimumFraction: 0.95, lower: null, upper: null}` | not per image: `anchors` (one record per ROI) and `summary` |

Details shared by both implementations:

- Standard deviations are population values (divide by `n`).
- PSNR and SSIM follow scikit-image: SSIM uses a uniform `winSize` window with
  sample covariance and averages over the map after removing a border of
  `(winSize - 1) / 2`. The data range is the reference's finite range
  (`reference`), the range of reference and candidate together (`pair`), or
  `value` (`fixed`). ROI SSIM is computed for rectangles only.
- NaN pixels are excluded from every statistic. PSNR skips pixel pairs with a
  NaN, SSIM skips windows that contain one. `excluded` counts them.
- Local quality scores use the same SSIM estimator. A window must fit entirely
  inside the image and optional ROI, including ellipse and polygon masks. The
  5th percentile uses linear interpolation at rank `0.05 * (n - 1)`; the worst
  5% mean averages the lowest `ceil(0.05 * n)` scores. The below-threshold
  percentage uses a strict `<` comparison over finite windows. `worstX` and
  `worstY` are native pixel-center coordinates; ties choose the first window
  in row-major order. With no valid windows a per-image `error` explains why.
  Full maps are transient browser data, excluded from JSON results and
  recomputed when reopened. These are diagnostic summaries, not a novel metric.
- ROI robustness needs exactly two `images`, A then B, and compares them
  against the reference. Each audited ROI is moved by every integer shift
  `(dx, dy)` with `max(|dx|, |dy|) <= radius`; the images never move. The
  margin is the score of A minus the score of B, higher is better: mean SSIM
  over windows entirely inside the ROI, `10 log10(MSE_B / MSE_A)` dB for PSNR,
  or the mean of the lowest `ceil(0.05 n)` local SSIM windows. Mean SSIM and
  MSE use summed-area tables of the full-image SSIM map and squared error, so
  every shift costs four look-ups. The order at a shift is +1, -1 or 0 (tie)
  using `tolerance`. Each anchor reports `status`: `reversed` with the
  smallest Chebyshev `reversalRadius` and its shift `dx`, `dy` (ties of
  radius take the smallest `dy`, then `dx`), `none_within_search`,
  `baseline_tie`, `numerically_ambiguous` (some shift lies within `guardBand`
  of the tolerance; `null` uses 2e-7 for SSIM metrics and 2e-5 dB for PSNR) or
  `invalid` (a shift leaves the finite pixels). Records keep `baselineMargin`,
  `witnessMargin`, `minMargin`, `maxMargin`, both scores at the origin and at
  the shift (PSNR in dB), and every margin in `margins`, row-major from
  `(-radius, -radius)`. A bound ROI must be a rectangle that stays inside the
  image at every shift. Without one, anchors of side `grid.side` start at
  `(radius, radius)` on a `grid.stride` grid; an anchor is kept when every
  shifted crop is finite in all three images and at least `minimumFraction`
  of its reference pixels lie strictly between `lower` and `upper` (no bound
  when `null`). When more than `maxAnchors` qualify, positions
  `numpy.linspace(0, n - 1, maxAnchors)` truncated to integers are kept.
  `summary.reversalPercent` counts reversed anchors over reversed plus stable
  ones. A reversal shows the ranking depends on placement within the tested
  neighbourhood; it is not evidence that either image is better.
- Histograms follow `numpy.histogram`: equal-width bins, values outside the
  range ignored, the last bin closed. The `shared` range spans all bound
  images inside the selection.
- NPS tiles each ROI's bounding box from its top-left pixel with
  non-overlapping `size × size` patches and keeps patches that lie entirely in
  the ROI and contain no NaN. See [the NPS notes](nps.md) for the estimator.
  `pixelSpacing` overrides the image spacing. Without either, the analysis is
  invalid. `frequencyUnit: "pixel"` instead uses unit pixel spacing, reports
  cycles/pixel and value² px², and leaves the image's physical metadata unchanged.

## Results and numbers

`results` is `null` until computed. Otherwise `status` is `ok` or `invalid`,
with `message` explaining an invalid result. Per-image values sit under
`perImage[imageId]`. JSON has no NaN or infinity, so a NaN is written as
`null`, and infinities as the strings `"inf"` and `"-inf"`.

Browser and Python results agree to a relative error of `1e-5` with an
absolute floor of `1e-5`, the tolerance used for the reference fixtures.

## Layout

`layout` holds panel order, pinning, the display window and each panel's
`display` settings (figure inset, histogram percent and hidden bins, profile
normalization and subtraction). It never affects a computed number and Python
ignores it.

## Migration from single-tool sessions

A schema 1 session exported from a single tool page opens in the workspace as
one analysis. Rectangles, ellipses and lassos become `rect`, `ellipse` and
`polygon` selections. Conversion keeps the pixels each tool measured: the ROI,
contrast and histogram tools used `floor(x)` and `floor(w)`, so their
rectangles become integers by that rule; the NPS tool tiled from `ceil(x)` to
`floor(x + w)`. The profile tool treated integer coordinates as pixel centres,
so its line moves by half a pixel to keep sampling the same points.
The old tool pages now redirect to the workspace.

### Masked histograms

The `masked-statistics` analysis takes the statistics settings and optional
ROI. Its required `reference` binds a mask. Finite nonzero mask values define
inclusion. The mask must be distinct from measured images and match their
geometry. Each result has the statistics fields.

### Sampled transfer functions

The `mtf` type requires an `roi`. Set `axis` to `x` (vertical edge, default),
`y` (horizontal edge) or `radial` (circular insert), and `frequencyUnit`
to `mm` (default) or `pixel`. The [method notes](../content/methods.md)
describe ROI requirements. Each image returns `contrast`, `f50`, `f10`,
`frequency` and normalized magnitude `mtf`. The transform length is the
next power of two at least four times the derivative length, minimum 256.
Missing crossings are null. Disk TTF uses the same array field.
