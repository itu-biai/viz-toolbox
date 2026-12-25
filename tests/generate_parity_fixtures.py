"""Write images and a Python-computed workspace that the JS tests must reproduce.

Run from the repository root with the package installed:
    python tests/generate_parity_fixtures.py
"""

from pathlib import Path

import numpy as np
import tifffile
from PIL import Image

from viz_toolbox import compute, read_image
from viz_toolbox.workspace import SCHEMA_VERSION, WORKSPACE_FORMAT, software_record, write_json

OUTPUT = Path(__file__).resolve().parent / "fixtures" / "parity"
DICOM = Path(__file__).resolve().parent / "fixtures" / "dicom"
SIZE = 96


def images():
    rng = np.random.default_rng(2026_09_29)
    y, x = np.mgrid[:SIZE, :SIZE]
    phantom = 40 + 0.3 * x + 0.2 * y + np.where((x - 60) ** 2 + (y - 36) ** 2 < 144, 60, 0)
    reference = phantom.astype(np.float32)
    noisy = (phantom + rng.normal(0, 6, phantom.shape)).astype(np.float32)
    noisy[3, 5] = np.nan
    noisy[70, 70] = np.nan
    smooth = (phantom + rng.normal(0, 2, phantom.shape)).astype(np.float32)
    integer = np.clip(phantom * 200 + rng.normal(0, 400, phantom.shape), 0, 65535).astype(np.uint16)
    rival = (phantom + rng.normal(0, 2, phantom.shape)).astype(np.float32)
    return {
        "reference.tif": reference,
        "noisy.tif": noisy,
        "smooth.tif": smooth,
        "integer.png": integer,
        "rival.tif": rival,
    }


def write_images():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for name, data in images().items():
        if name.endswith(".png"):
            Image.fromarray(data).save(OUTPUT / name)
        else:
            tifffile.imwrite(OUTPUT / name, data, compression=None)


SELECTIONS = [
    {"id": "lesion", "name": "Lesion", "shape": "ellipse", "x": 48.3, "y": 24.6, "w": 23.5, "h": 22.8},
    {"id": "bg", "name": "Background", "shape": "rect", "x": 8, "y": 50, "w": 32, "h": 34},
    {"id": "box", "name": "Box", "shape": "rect", "x": 10.5, "y": 9.25, "w": 40.4, "h": 30},
    {"id": "tri", "name": "Triangle", "shape": "polygon", "points": [[5, 90], [90, 88.5], [47.2, 45.1]]},
    {"id": "noise", "name": "Noise", "shape": "rect", "x": 0, "y": 40, "w": 64, "h": 56},
    {"id": "line", "name": "Profile", "shape": "line", "x0": 12.3, "y0": 30.1, "x1": 84.9, "y1": 41.7, "thickness": 3},
]

ANALYSES = [
    {"id": "quality", "type": "quality", "images": ["noisy", "smooth"], "reference": "reference",
     "selections": {"roi": "box"}, "parameters": {"dataRange": {"mode": "pair"}}},
    {"id": "quality_ellipse", "type": "quality", "images": ["smooth"], "reference": "reference",
     "selections": {"roi": "lesion"}, "parameters": {"dataRange": {"mode": "fixed", "value": 255}, "winSize": 5}},
    {"id": "contrast", "type": "contrast", "images": ["reference", "noisy", "smooth"], "reference": None,
     "selections": {"signal": "lesion", "background": "bg"}, "parameters": {}},
    {"id": "histogram", "type": "statistics", "images": ["noisy", "smooth"], "reference": None,
     "selections": {"roi": "tri"}, "parameters": {"bins": 24}},
    {"id": "histogram_fixed", "type": "statistics", "images": ["integer"], "reference": None,
     "selections": {"roi": None}, "parameters": {"bins": 50, "range": {"mode": "fixed", "min": 5000, "max": 30000}}},
    {"id": "profile", "type": "profile", "images": ["reference", "noisy"], "reference": None,
     "selections": {"line": "line"}, "parameters": {"thickness": 3}},
    {"id": "nps", "type": "nps", "images": ["noisy", "smooth"], "reference": None,
     "selections": {"rois": ["noise", "bg"]},
     "parameters": {"size": 16, "detrend": "plane", "hann": True, "pool": True,
                    "pixelSpacing": {"row": 0.7, "column": 0.8}}},
    {"id": "difference", "type": "difference", "images": ["noisy", "smooth"], "reference": "reference",
     "selections": {"roi": "tri"}, "parameters": {}},
    {"id": "zoom", "type": "zoom", "images": ["noisy"], "reference": None,
     "selections": {"region": "box"}, "parameters": {"factor": 4}},
    {"id": "dicom_padding", "type": "statistics", "images": ["ct_padding"], "reference": None,
     "selections": {"roi": None}, "parameters": {"bins": 16}},
    {"id": "dicom_frames", "type": "quality", "images": ["enhanced_f2"], "reference": "enhanced_f0",
     "selections": {}, "parameters": {"dataRange": {"mode": "fixed", "value": 4096}}},
    {"id": "dicom_series", "type": "statistics", "images": ["series"], "reference": None,
     "selections": {}, "parameters": {"bins": 4}},
    {"id": "mismatch", "type": "difference", "images": ["integer"], "reference": "smooth",
     "selections": {}, "parameters": {}},
    {"id": "local_full", "type": "local-quality", "images": ["noisy", "smooth"], "reference": "reference",
     "selections": {}, "parameters": {"dataRange": {"mode": "pair"}}},
    {"id": "local_ellipse", "type": "local-quality", "images": ["noisy", "smooth"], "reference": "reference",
     "selections": {"roi": "lesion"}, "parameters": {"dataRange": {"mode": "fixed", "value": 255}, "winSize": 5, "threshold": 0.6}},
    {"id": "local_polygon", "type": "local-quality", "images": ["noisy"], "reference": "reference",
     "selections": {"roi": "tri"}, "parameters": {"winSize": 9}},
    {"id": "robust_ssim", "type": "roi-robustness", "images": ["smooth", "rival"], "reference": "reference",
     "selections": {"roi": "bg"}, "parameters": {"dataRange": {"mode": "fixed", "value": 255}, "radius": 4}},
    {"id": "robust_psnr", "type": "roi-robustness", "images": ["rival", "smooth"], "reference": "reference",
     "selections": {"roi": "bg"}, "parameters": {"metric": "psnr", "radius": 6, "tolerance": 0.01}},
    {"id": "robust_tail", "type": "roi-robustness", "images": ["noisy", "smooth"], "reference": "reference",
     "selections": {"roi": "box"},
     "parameters": {"metric": "ssim-lower-tail", "winSize": 5, "radius": 3, "dataRange": {"mode": "pair"}}},
    {"id": "robust_grid", "type": "roi-robustness", "images": ["smooth", "rival"], "reference": "reference",
     "selections": {"roi": None},
     "parameters": {"radius": 4, "tolerance": 0.001,
                    "grid": {"side": 24, "stride": 16, "maxAnchors": 3, "minimumFraction": 0.5,
                             "lower": 50, "upper": 120}}},
    {"id": "robust_ellipse", "type": "roi-robustness", "images": ["noisy", "smooth"], "reference": "reference",
     "selections": {"roi": "lesion"}, "parameters": {}},
]


def main():
    write_images()
    loaded = {}
    for name in images():
        image_id = Path(name).stem
        loaded[image_id] = read_image(OUTPUT / name, image_id)
    loaded["ct_padding"] = read_image(DICOM / "ct_padding.dcm", "ct_padding")
    loaded["enhanced_f0"] = read_image(DICOM / "enhanced_ct.dcm", "enhanced_f0", 0)
    loaded["enhanced_f2"] = read_image(DICOM / "enhanced_ct.dcm", "enhanced_f2", 2)
    loaded["series"] = read_image(DICOM / "series", "series", 1)
    loaded["integer"].pixel_spacing = {"row": 0.5, "column": 0.5}
    loaded["smooth"].pixel_spacing = {"row": 0.7, "column": 0.8}
    workspace = {
        "format": WORKSPACE_FORMAT,
        "schemaVersion": SCHEMA_VERSION,
        "software": software_record(),
        "images": [image.record() for image in loaded.values()],
        "selections": SELECTIONS,
        "analyses": [{**analysis, "results": None} for analysis in ANALYSES],
    }
    result = compute(workspace, loaded)
    result["created"] = "2026-09-29T00:00:00Z"
    write_json(result, OUTPUT / "python.workspace.json")


if __name__ == "__main__":
    main()
