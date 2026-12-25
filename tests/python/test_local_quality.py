import json

import numpy as np
import pytest

from viz_toolbox import metrics
from viz_toolbox.analysis import run_analysis
from viz_toolbox.io import LoadedImage
from helpers import FIXTURES


@pytest.mark.parametrize("fixture", json.loads((FIXTURES / "local_quality.json").read_text()))
def test_ssim_map_matches_scikit_image_pixelwise(fixture):
    shape = (fixture["height"], fixture["width"])
    reference = np.array(fixture["reference"], dtype=np.float32).reshape(shape)
    candidate = np.array(fixture["candidate"], dtype=np.float32).reshape(shape)
    expected = np.array(fixture["scores"], dtype=float).reshape(shape)
    actual = metrics.ssim_map(candidate, reference, fixture["dataRange"], fixture["winSize"])
    np.testing.assert_allclose(actual, expected, atol=1e-9, rtol=1e-9, equal_nan=True)
    assert np.nanmean(actual) == pytest.approx(fixture["mean"], abs=1e-9)


def inputs():
    data = np.arange(400, dtype=np.float32).reshape(20, 20)
    images = {
        key: LoadedImage(id=key, name=key, data=data.copy(), sha256="a" * 64, format="TIFF", bit_depth=32)
        for key in ("ref", "img")
    }
    analysis = {"id": "local", "type": "local-quality", "images": ["img"], "reference": "ref",
                "selections": {}, "parameters": {"dataRange": {"mode": "fixed", "value": 400}}}
    return images, analysis


def test_identical_and_roi_windows():
    images, analysis = inputs()
    roi = {"id": "roi", "name": "ROI", "shape": "rect", "x": 4, "y": 4, "w": 10, "h": 10}
    result = run_analysis({**analysis, "selections": {"roi": "roi"}}, images, {"roi": roi})
    score = result["perImage"]["img"]
    assert score["n"] == 16
    assert score["mean"] == score["p05"] == score["lowerTailMean"] == 1
    assert score["std"] == score["belowThresholdPercent"] == 0
    assert (score["worstX"], score["worstY"]) == (7.5, 7.5)
    assert "maps" not in result


@pytest.mark.parametrize("parameters", [{"winSize": 4}, {"winSize": None}, {"threshold": 2}, {"threshold": None},
                                         {"threshold": True}, {"K1": 0}, {"K1": True}, {"dataRange": None},
                                         {"dataRange": {"mode": "unknown"}}, {"dataRange": {"mode": "fixed", "value": 0}}])
def test_bad_settings_are_invalid(parameters):
    images, analysis = inputs()
    result = run_analysis({**analysis, "parameters": {**analysis["parameters"], **parameters}}, images, {})
    assert result["status"] == "invalid"


def test_no_finite_windows():
    images, analysis = inputs()
    images["img"].data[:] = np.nan
    assert "No finite" in run_analysis(analysis, images, {})["perImage"]["img"]["error"]
