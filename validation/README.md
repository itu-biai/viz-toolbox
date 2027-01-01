# Validation protocol

Run `make validate` with Python dependencies from `tests/requirements.txt`
installed. Set `VALIDATION_PYTHON` if they are in a virtual environment. The
command prepares native float32 arrays and independent NumPy/scikit-image
reference values, runs the browser metric functions in Deno, then regenerates
[`report.md`](report.md) from the bundled example images. The file hashes and
package versions in the report tie the numbers to their inputs.

The example report is an implementation agreement check. The examples are not
the public CT study dataset. The full study still needs paired Mayo or LoDoPaB
CT images, the lab reconstruction outputs, ImageJ/Fiji and ImQuest results,
and measurements in Chrome, Firefox and Safari. Do not use the example table
as clinical or public-dataset validation evidence.

To add a local paired image set, copy `examples.json` and change `source`,
`reference`, `candidates`, native-pixel ROIs, NPS patches, pixel spacing and
data range. `prepare.py` accepts PNG, TIFF and single-frame DICOM files. Run
the two commands in `make validate` with the new manifest and a separate report
path. Keep patient image bytes outside the repository. Record the dataset
release, case identifiers, license, slice selection and original file hashes.

For an external-tool comparison, record the tool version and settings before
comparing numbers. Align SSIM window size, border handling, covariance and
data range; align CNR and SNR ROI coordinates and population or sample SD;
align NPS patch size, detrending, window correction, pixel spacing and radial
binning. Report a difference as intentional only when the settings explain it.
ImageJ/Fiji can be run [headlessly](https://imagej.net/scripting/headless).
The [ImQuest site](https://imquest.vm.duke.edu/) provides its CT NPS interface.

Run `deno run --allow-read --allow-net validation/benchmark_server.js` and open
<http://127.0.0.1:8765/> in each browser. Run the benchmark five times per
browser on the same machine, save each JSON, and report median and spread per
image size. The page measures 256, 512 and 1024 pixel images, plus four-patch
64 pixel NPS. The heap field is browser dependent and may be unavailable.

Public sources: [AAPM Low Dose CT Grand Challenge](https://www.aapm.org/grandchallenge/lowdosect/),
[Mayo CT data resources](https://www.mayo.edu/research/centers-programs/ct-clinical-innovation-center/resources),
and [LoDoPaB-CT on Zenodo](https://zenodo.org/records/3384092). LoDoPaB's
published archive is approximately 55 GB, so select and document a fixed
subset before running the study.

## Fixed external check

[External agreement](external.md) uses three public LoDoPaB test slices with
synthetic filtered backprojection. To reproduce on Linux with Deno and uv,
run this from the repository root.

```bash
UV_PROJECT_ENVIRONMENT="$HOME/.cache/viz-toolbox/venv" uv run --frozen --extra dicom --extra test --with jdk4py==25.0.5.1 --with jpype1==1.8.1 python validation/external.py
```

The script downloads three hash-pinned arrays and ImageJ into the user
cache and writes intermediate reconstructions to a temporary directory.
The full paired low-dose study, lab reconstructions, ImQuest comparison
and multi-browser performance study remain separate work.
