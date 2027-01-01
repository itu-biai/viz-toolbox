# viz-toolbox for Python

The `viz-toolbox` Python package replays workspaces exported from the
[viz-toolbox workspace](https://viz.biailab.com/) and runs the same
analyses over a cohort. The browser remains usable without Python or a
server. The two exchange JSON files described in
[the protocol format](https://github.com/itu-biai/viz-toolbox/blob/main/docs/protocol.md).
They share that format, not code: each implements the metrics independently
and the test suites check that both agree.

## Install

```bash
pip install -e .                 # NumPy, Pillow and tifffile
pip install -e ".[dicom]"        # adds pydicom and pylibjpeg decoders
```

The package has not been published to PyPI yet.

## Replay a browser workspace

Export a workspace from the browser, then point `replay` at the folders that
hold the original files:

```bash
viz-toolbox replay ct-study.workspace.json --images ./images --output replayed.json
```

Each file is found by name and SHA-256 hash. A file with the same name but
different bytes is rejected. Every analysis is recomputed and compared with the
stored browser values at a relative tolerance of `1e-5`. The command exits
with status 1 when a value differs.

## Run a protocol over a cohort

A protocol is a workspace whose images are roles. Export one from the browser
with **Export protocol**, or write it by hand:

```json
{
  "format": "viz-toolbox-protocol",
  "schemaVersion": 1,
  "roles": [
    { "id": "reference", "pattern": "*_ref.dcm" },
    { "id": "fdk", "pattern": "*_fdk.dcm" }
  ],
  "selections": [
    { "id": "liver", "name": "Liver", "shape": "ellipse",
      "units": "mm", "x": -40, "y": 10, "w": 30, "h": 30 }
  ],
  "analyses": [
    { "id": "q", "type": "quality", "images": ["fdk"], "reference": "reference",
      "selections": { "roi": "liver" }, "parameters": {} }
  ]
}
```

Bind files explicitly, either with one directory per case, where each role
pattern must match exactly one entry:

```bash
viz-toolbox run protocol.json --cases ./cohort --output ./results
```

or with a CSV manifest with columns `case,role,path` and an optional `frame`:

```bash
viz-toolbox run protocol.json --manifest cohort.csv --output ./results
```

The output folder holds one workspace per case in `cases/`, which reopens in
the browser, a long-format `results.csv` of every scalar result, and
`run.json` with the protocol hash, file hashes and software versions.

A pattern that matches a directory loads the DICOM series inside it. Use
`frame` to choose the slice.

## Open results in the browser

```bash
viz-toolbox bundle results/cases/case01.workspace.json --images ./cohort/case01 --output bundle
```

The bundle folder holds the workspace, a copy of its images and a README. In
the browser workspace, choose **Import workspace**, then **Reopen images**.
Nothing is uploaded.

## Use it from Python

```python
from viz_toolbox import compute, instantiate, read_image
from viz_toolbox.workspace import load_json

protocol = load_json("protocol.json")
images = {"reference": read_image("case01/ref.dcm", "reference"),
          "fdk": read_image("case01/fdk.dcm", "fdk")}
workspace = compute(instantiate(protocol, images), images)
print(workspace["analyses"][0]["results"]["perImage"]["fdk"]["psnr"])
```

`examples/python/cohort_protocol.ipynb` builds a synthetic cohort, runs a
protocol and reads the results.

## Scope

Analyses are two-dimensional. By default each stack contributes its selected
frame. To measure all frames, use the following command.

```bash
viz-toolbox run protocol.json --cases ./cohort --all-frames --output ./results
```

All roles in a case must have equal frame counts. This overrides frame choices,
matches slices by zero-based index and writes one replayable workspace per
frame to `cases/<case>/`. Check registration and ordering first.

Both modes produce `summary.csv` and a local `summary.html`. Each case contributes
one mean of finite observations. A minus B uses only common finite frames
within each matched case. The summaries include population SD, quartiles,
and percentile intervals for the mean from 2,000 case resamples with seed 42.
Single cases have no interval. Check case counts and `results.csv` for missing,
infinite and invalid results. Interpret intervals only for independent cases.
 DICOM support covers what pydicom and the pylibjpeg plugins
decode, which includes JPEG 2000. The browser does not decode JPEG 2000.
