# Roadmap and acceptance checks

Each milestone lands as a separate commit on main. Only the final build goes to
production. Reuse the native pixel coordinate system and keep files on device.

## 0.2 Reliability and editing

Fix stale results, spacing entry and export, bundle collisions and validation
drift. Add selection history, numeric edits and private sessions. Exercise
drawing, edits, removal, reload and export in Chromium. Require formatting,
lint, Hugo build, Deno and Python tests in CI.

## 0.3 Comparison and figures

Compare two aligned images with a movable divider or timed blink. Link slice
indices only for compatible stacks. Compose labelled print figures with
configurable columns, ROI annotations and physical scale bars. Verify switching
modes, linked frames and a PNG download.

## 0.4 Volumes and cohorts

Reuse the two-dimensional metric implementations across all matching DICOM
frames. Import aligned binary masks for ROI statistics. Summarize scalar
measurements per case before paired cohort comparisons. Test mismatched
geometry, missing observations, multiframe replay and statistics.

## 0.5 CT evaluation and citation

Implement a documented edge transfer measurement with physical units, curve
export and synthetic reference checks. Run an independent external data check,
record sources, parameters and limitations, and align package and citation
versions. Keep any outstanding external study or archive steps explicit.

## Deployment

Run all suites and regenerate validation in a clean build. Check remote changes,
keep a rollback copy, publish to viz.biailab.com, and verify the served revision,
worker, styles and examples. Exclude source data and private files.
