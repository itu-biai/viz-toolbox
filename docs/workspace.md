# Analysis workspace

The workspace is the site's home page. It keeps images, selections and
analyses in one session. Images are decoded once and shared by every panel.
The former single-tool URLs (`/roi/`, `/cnr/`, `/profile/`, `/zoom/`,
`/diff/`, `/histogram/`, `/nps/` and `/workspace/`) redirect to it.

## Images

Choose **Add images**, drop files on the image list, or **Load examples**.
Images of different sizes can be loaded together. A panel that compares images
of different dimensions or pixel spacing reports the mismatch instead of
resampling. Register the images first.

Each image shows its dimensions, value unit, bit depth and format. Enter the
row and column spacing in millimetres when a file carries none. The star marks
the default reference for new panels. The workspace holds up to 32 images and
1 GB of decoded pixels.

A greyscale file that stores signed values such as HU in an unsigned 16-bit
PNG or TIFF needs a value **offset**. The offset is added to every stored value
before display, readouts and every analysis, and is saved with the workspace.
When the values straddle 32768, as HU shifted by +32768 do, the image offers
**Use -32768**. A shared offset leaves PSNR unchanged, but SSIM depends on where
zero lies, so give every compared image the same scale.

The automatic window spans the image's minimum to maximum. When at least 1% of
the pixels hold the minimum, as the padding outside a CT reconstruction circle
does, that value is left out of the range.

## Selections

Draw with **Rect** (`R`), **Ellipse** (`E`), **Polygon** (`P`, click points,
then Enter, double-click or click the first point) and **Line** (`L`). Use
**Select** (`V`) to pick and drag a selection, the arrow keys to nudge it by
one pixel (ten with Shift), and Delete to remove it. Rename a selection in the
list. Rectangles and ellipses snap to pixel edges.

A selection is shared by every panel bound to it. Moving it marks those panels
stale and recomputes them.

## Panels

**Add analysis** opens a panel for PSNR and SSIM, local SSIM maps, ROI
contrast, histogram and statistics, line profile, noise power spectrum,
difference, zoom or ROI robustness. Each panel
lists its images, its reference and the selection for each role, so the same
analysis can be opened twice with different inputs. **Duplicate** copies a
panel. Panels can be pinned to the top, collapsed, reordered and closed.

The status chip reads `computing…`, `current`, `stale` or `invalid`. An
invalid panel says why, for example a missing selection or an image without
pixel spacing. Calculations run in a background worker, and a newer request
replaces an outdated one.

Some panel settings only shape the plot or figure and never change a computed
number:

- **PSNR / SSIM** and **ROI contrast**: the magnification of the inset in the
  PNG figure.
- **Histogram and statistics**: percent of selection pixels, hiding the first
  bins and a log scale. The **Channel** setting is a parameter: it measures the
  red, green or blue plane of colour images instead of the luminance value.
  Greyscale images have one value per pixel, which every channel reads.
- **Line profile**: min-max normalization per image and subtracting one
  image's profile. The table keeps the measured values; the profile CSV holds
  the plotted curves and names the steps in its header.
- **Difference**: absolute, squared or signed maps, the colour map and the
  gain. A colour bar shows the value range.
- **Noise power spectrum**: a log scale.

The NPS **Frequency** parameter chooses cycles/mm (requires pixel spacing)
or cycles/pixel (uses native pixels without physical metadata). See the
[NPS notes](nps.md) for units, settings and interpretation of residual spectra.
- **Zoom**: the magnification.

## Local SSIM maps

Choose **Local SSIM map**, a reference and the images to compare. Each native
pixel is scored with a uniform SSIM window (7 × 7 by default). The color scale
is fixed from -1 to 1 across all images; higher values mean greater structural
similarity. **Overlay on image** blends the colors over the displayed image.
The outline marks the lowest-scoring window. Hover over a map for its score
and native pixel-center coordinates.

An optional rectangle, ellipse or polygon limits the analysis. Only windows
entirely inside the selection, image bounds and finite pixels are scored;
uncolored areas are excluded. Small selections may contain no complete window,
in which case the table explains why that image has no scores.

The table shows the mean, 5th percentile, worst 5% mean, population standard
deviation, minimum, percentage below the chosen threshold, valid-window count,
lowest-window coordinates and data range. These describe overlapping local
windows, not independent observations or a new quality metric. The threshold
is a user-chosen diagnostic cutoff, not a clinical pass/fail criterion.

**Download CSV** exports the summary; **Download map CSV** exports every finite
window's score and center coordinates. **Download PNG** exports the maps with
their common color scale. Workspace JSON and share links retain parameters and
display settings; JSON also retains the numeric summary. Map arrays are
regenerated from the source images, so they do not enlarge workspace files.
Python replay and cohort protocols support the same analysis and summaries.

## ROI robustness

Choose **ROI robustness**, a reference and two methods, A and B, and a
rectangle ROI. The panel moves the same ROI over all images by every shift up
to the search radius (8 pixels by default) and asks whether the image that
scores better at the original position still scores better. The metric is
mean SSIM, PSNR or the worst 5% local SSIM mean, as in the local SSIM panel.

The sentence above the figures states the result: the smallest shift that
reverses the order, with the margin before and after, or that the order holds
for every shift within the radius. The margin map shows A minus B for each
shift: red favors A, blue favors B, gray is within the tie tolerance. The
square marks the origin and the orange square the reversing shift. Beside it,
the reference shows the original ROI (solid) and the reversing ROI (dashed).

**Add reversing ROI as selection** creates the shifted rectangle as a new
selection, so any other panel (zoom, local SSIM map, profile, difference) can
show both placements side by side. **Margin grid CSV** exports every shift's
margin; **Download PNG** exports the overlay, the margin map and the result.

Without an ROI the panel scans a grid of ROIs chosen from the reference alone
(side, stride, maximum count and an optional in-range reference fraction) and
reports how many reverse. Run the same panel over a cohort with
**Export protocol** and `viz-toolbox run`; the Python package computes the
same records.

A tie at the origin, or a shift whose margin lies within the guard band of
the tolerance, is reported rather than counted. No reversal within the radius
says nothing about larger shifts. A reversal shows that the comparison
depends on where the ROI is placed; it does not show that either image is
better.

## Exports

Every panel downloads its table as CSV. **Download PNG** saves a 300 DPI
figure with a white background, a legend for plots and the source revision in
the corner. PSNR / SSIM and ROI contrast figures show each image with its
selections, an inset of the first selection and its metrics. Difference
figures add the colour bar and the MAE and RMSE of each map. **PNG** in the
viewer toolbar saves the viewer as shown, side by side when the grid is on.

## Viewer

`[` and `]` step through images, `+`, `-` and `0` zoom, and `H` or holding
Space pans. **Lens** (`Z`) magnifies the point under the cursor by 2 to 16
times on every image at once, so textures can be compared side by side. **Side by side** (`G`) shows every image in a grid with automatic
or fixed columns. Zoom and pan are linked across the grid, selections appear
on every image and can be drawn on any of them, and clicking an image makes it
the active one for the window, slice and readout controls. The grid choice is
saved with the workspace layout. The readout shows the native pixel, its physical position and its
value. The window applies to all images unless **Same window for all images**
is cleared.

## Saving and sharing

**Export workspace** writes a JSON file with image names and SHA-256 hashes,
selections, analyses, parameters, numeric results and the panel layout. It
does not contain pixels. **Import workspace** restores it. Bundled examples
reload automatically; for other images choose **Reopen images** and select the
original files, which are matched by hash. Every analysis is then recomputed
and compared with the stored numbers.

The same file replays in Python with `viz-toolbox replay`. **Export protocol**
turns the workspace into a reusable protocol for `viz-toolbox run`. See the
[Python guide](python.md) and the [format](protocol.md).

**Copy link** puts the workspace, without results, into a URL. Opening the
link restores the selections and panels, then asks for any local images.

Session JSON files saved by the former single-tool pages import directly.

The workspace is also saved in the browser's local storage on this device
(IndexedDB), together with the original bytes of the local image files.
Reloading the page restores the images, selections, panels and layout and
recomputes every analysis. Bundled examples are fetched again instead of
stored. If the restore fails, or the previous one never finished, the saved
copy is discarded and the page starts empty. **New workspace** clears the
workspace and the saved copy. A shared link takes precedence over the saved
copy.

## Editing and storage

Select a shape to edit its native coordinates in the sidebar. Choose **Apply
pixels** to commit the edit. **Undo** and **Redo** keep the last 50 selection
changes in memory. Use Ctrl or Cmd with Z, adding Shift to redo. Enter both
spacing values for files without calibrated spacing. Protocols retain manual
spacing as a fallback when a case has no spacing metadata.

**Open private session** opens a fresh tab with local file caching and workspace
autosave disabled. Closing that tab discards the session. The saved workspace
in a regular tab stays intact. Exports and shared links still contain metadata.
When copying a link, choose whether to replace local image names, source names,
selection names and panel labels. Check IDs and other metadata before sharing.

## Comparing and composing

In single image mode, choose **Split** or **Blink** and a second image. Split
keeps the active image on the left. Blink switches every 800 ms and labels the
visible image. Choose **Compare** to stop. Use **Link slice indices** to step
equal length, compatible stacks together with the slider. Indices assume
registered volumes with the same ordering. Check alignment before comparing.

**Compose figure** offers editable captions, inclusion checkboxes, columns,
ROI outlines, an inset of the selected ROI and horizontal scale bars in mm
when calibrated. A current Difference panel can provide the maps and shared
colorbar. Inspect the preview and download the 300 DPI PNG.

## Masks and volumes

Load an aligned single-channel mask with **Add images**, then open **Mask
statistics**. The last loaded image is the initial mask. Select a different
one under **Mask (nonzero)** as needed. Finite nonzero pixels define foreground,
intersected with any ROI. Select the measured images separately. The mask
travels as a hashed source in a workspace or as a role in a protocol.

For scalar measurements on equal length DICOM stacks choose **All slices
CSV**. A separate worker measures every zero-based frame at the same ROI
coordinates without moving the viewer. Click again to cancel. Verify slice
alignment first. For case-level aggregation see the [Python guide](python.md).
