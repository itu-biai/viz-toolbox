from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "tests" / "fixtures"
PARITY = FIXTURES / "parity"

PROTOCOL = {
    "format": "viz-toolbox-protocol",
    "schemaVersion": 1,
    "roles": [
        {"id": "reference", "pattern": "*_ref.tif", "pixelSpacing": {"row": 0.5, "column": 0.5}},
        {"id": "recon", "pattern": "*_recon.tif", "pixelSpacing": {"row": 0.5, "column": 0.5}},
    ],
    "selections": [
        {"id": "centre", "name": "Centre", "shape": "ellipse", "units": "mm", "x": -5, "y": -5, "w": 10, "h": 10},
        {"id": "half", "name": "Left half", "shape": "rect", "units": "fraction", "x": 0, "y": 0, "w": 0.5, "h": 1},
    ],
    "analyses": [
        {"id": "q", "type": "quality", "images": ["recon"], "reference": "reference",
         "selections": {"roi": "half"}, "parameters": {}},
        {"id": "c", "type": "contrast", "images": ["reference", "recon"], "reference": None,
         "selections": {"signal": "centre", "background": "half"}, "parameters": {}},
        {"id": "n", "type": "nps", "images": ["recon"], "reference": None,
         "selections": {"rois": ["half"]}, "parameters": {"size": 16}},
    ],
}
