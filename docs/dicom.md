# DICOM loading

DICOM files are parsed and decoded in the browser by `assets/js/dicom.js`.
The Python package reads the same files with pydicom. Both apply the rules
below, and `tests/fixtures/dicom` checks that they produce identical values.

## Values and units

Stored values are extracted using Bits Allocated, Bits Stored, High Bit and
Pixel Representation. Pixels equal to the Pixel Padding Value, or between it
and the Pixel Padding Range Limit, become NaN before rescaling and are left out
of every measurement. The remaining values are multiplied by Rescale Slope and
offset by Rescale Intercept.

The unit is taken from Rescale Type when present (`US`, unspecified, gives no
unit). Without a Rescale Type, a CT image (Modality `CT` or a CT storage SOP
class) with a rescale is in HU, as the CT Image module defines. Otherwise the
unit is unknown. Slope and intercept alone do not establish HU, so an MR or a
secondary capture image is not labelled HU.

For enhanced multiframe objects, rescale, Rescale Type and Pixel Spacing come
from the Per-frame Functional Groups for that frame, then from the Shared
Functional Groups.

## Transfer syntaxes

| Transfer syntax | Browser | Python |
| --- | --- | --- |
| Implicit VR Little Endian, Explicit VR Little Endian | yes | yes |
| Explicit VR Big Endian (retired) | yes | yes |
| Deflated Explicit VR Little Endian | yes | yes |
| RLE Lossless | yes | yes |
| JPEG Lossless, process 14 (`.4.57`, `.4.70`) | yes | with pylibjpeg-libjpeg |
| JPEG Baseline and Extended (lossy) | no | with pylibjpeg-libjpeg |
| JPEG-LS | no | with pylibjpeg plugins or GDCM |
| JPEG 2000, HTJ2K | no | with pylibjpeg-openjpeg |

Lossy JPEG is not decoded in the browser because different JPEG decoders can
return slightly different values, which would break agreement with Python.
Convert such files with `dcmdjpeg`, `gdcmconv --raw` or pydicom, or analyze
them in Python.

Only monochrome images (Samples per Pixel of 1) are supported. Encapsulated
multiframe data needs a Basic Offset Table unless there is one fragment per
frame.

## Series and multiframe objects

Dropping several single-frame files of one series (same Series Instance UID)
creates one image with a slice slider. Slices are ordered by their position
along the normal from Image Orientation (Patient), then by Instance Number,
then by file name. A multiframe file also gets a slice slider. The workspace
records the selected slice as `frame`. A series is identified by the SHA-256
of its file hashes in slice order, and each file is listed in `sources`.

Analyses remain two-dimensional and use the selected slice.
