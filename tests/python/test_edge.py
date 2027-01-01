import numpy as np
import pytest

from viz_toolbox import LoadedImage, run_analysis


@pytest.mark.parametrize("axis", ["x", "y"])
def test_edge_transfer(axis):
    data = np.tile([0, 0, 0, 1, 2, 2, 2, 2], (2, 1)).astype("f")
    image = LoadedImage("i", "i", data if axis == "x" else data.T, "0"*64, "TIFF", 32,
                        pixel_spacing={"row": 0.7, "column": 0.5})
    roi = dict(shape="rect", x=0, y=0, w=image.width, h=image.height)
    analysis = dict(type="mtf", images=["i"], selections={"roi": "r"}, parameters={"axis": axis})
    result = run_analysis(analysis, {"i": image}, {"r": roi})["perImage"]["i"]
    spacing = 0.5 if axis == "x" else 0.7
    np.testing.assert_allclose(result["mtf"], np.cos(np.pi * spacing * np.array(result["frequency"])), atol=1e-10)
    assert result["f50"] == pytest.approx(1/(3*spacing), abs=1e-4)
    data[0, 3] = np.nan
    assert run_analysis(analysis, {"i": image}, {"r": roi})["status"] == "invalid"


def test_radial_insert():
    y, x = np.ogrid[:64, :64]
    data = np.where(np.hypot(x-31.5, y-31.5) < 16, 100, 0).astype("f")
    image = LoadedImage("a", "a", data, "0"*64, "TIFF", 32)
    analysis = dict(type="mtf", images=["a"], selections={"roi": "r"},
                    parameters={"axis": "radial", "frequencyUnit": "pixel"})
    roi = dict(shape="ellipse", x=16, y=16, w=32, h=32)
    result = run_analysis(analysis, {"a": image}, {"r": roi})["perImage"]["a"]
    assert result["contrast"] == 100 and result["f50"] is None
    np.testing.assert_allclose(result["mtf"], 1)
    roi["x"] = 0
    assert run_analysis(analysis, {"a": image}, {"r": roi})["status"] == "invalid"
