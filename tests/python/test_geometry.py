import numpy as np
import pytest

from viz_toolbox.geometry import rasterize, resolve_selection, sample_profile


def test_area_rules_match_browser_counts():
    assert rasterize({"shape": "rect", "x": 2, "y": 3, "w": 4, "h": 2}, 10, 10).count == 8
    assert rasterize({"shape": "rect", "x": 1.4, "y": 1.6, "w": 2.2, "h": 1}, 10, 10).count == 3
    assert rasterize({"shape": "rect", "x": -3, "y": 8, "w": 5, "h": 5}, 10, 10).count == 4
    assert rasterize({"shape": "ellipse", "x": 0, "y": 0, "w": 4, "h": 4}, 8, 8).count == 12
    assert rasterize({"shape": "polygon", "points": [[0, 0], [4, 0], [0, 4]]}, 8, 8).count == 6


def test_profile_samples_pixel_centres():
    image = np.add.outer(10 * np.arange(8), np.arange(8)).astype(np.float32)
    values, distance, length = sample_profile(image, {"x0": 0.5, "y0": 2.5, "x1": 6.5, "y1": 2.5})
    np.testing.assert_allclose(values, np.arange(7) + 20)
    assert length == 6 and distance[-1] == 6
    thick, _, _ = sample_profile(image, {"x0": 0.5, "y0": 3.5, "x1": 6.5, "y1": 3.5}, 3)
    assert thick[2] == pytest.approx(32)


def test_fraction_and_mm_units_resolve_to_pixels():
    rect = {"id": "r", "name": "r", "shape": "rect", "units": "fraction", "x": 0.25, "y": 0.5, "w": 0.5, "h": 0.25}
    assert resolve_selection(rect, 200, 100) == {"id": "r", "name": "r", "shape": "rect", "x": 50, "y": 50, "w": 100, "h": 25}
    mm = {"id": "m", "name": "m", "shape": "ellipse", "units": "mm", "x": -10, "y": 5, "w": 20, "h": 10}
    resolved = resolve_selection(mm, 100, 100, {"row": 0.5, "column": 0.25})
    assert (resolved["x"], resolved["y"], resolved["w"], resolved["h"]) == (10, 60, 80, 20)
    with pytest.raises(ValueError):
        resolve_selection(mm, 100, 100, None)
