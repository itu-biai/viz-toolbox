import numpy as np
import pytest

from viz_toolbox.analysis import run_analysis
from viz_toolbox.io import LoadedImage


@pytest.mark.parametrize("hann", [False, True])
def test_pixel_spectrum_preserves_variance_and_ignores_physical_scale(hann):
    size = 64
    data = np.tile(np.sin(2 * np.pi * 8 * np.arange(size) / size), (size, 1)).astype(np.float32)
    image = LoadedImage("a", "sinusoid", data, "0" * 64, "TIFF", 32,
                        pixel_spacing={"row": 0.5, "column": 0.5})
    roi = {"id": "r", "name": "r", "shape": "rect", "x": 0, "y": 0, "w": size, "h": size}
    analysis = {"id": "n", "type": "nps", "images": ["a"], "selections": {"rois": ["r"]},
                "parameters": {"size": size, "frequencyUnit": "pixel", "hann": hann,
                               "pixelSpacing": {"row": 3, "column": 3}}}
    pixel = run_analysis(analysis, {"a": image}, {"r": roi})
    assert pixel["status"] == "ok"
    pixel = pixel["perImage"]["a"]
    assert pixel["peakFrequency"] == pytest.approx(8 / size)
    expected_variance = pixel["weightedVariance"] if hann else float(np.var(data.astype(float)))
    assert pixel["integratedVariance"] == pytest.approx(expected_variance)
    analysis["parameters"].update(frequencyUnit="mm", pixelSpacing=None)
    physical = run_analysis(analysis, {"a": image}, {"r": roi})["perImage"]["a"]
    assert physical["peakFrequency"] == pytest.approx(2 * pixel["peakFrequency"])
    np.testing.assert_allclose(physical["nps"], np.array(pixel["nps"]) * 0.25, atol=1e-12)
    assert physical["integratedVariance"] == pytest.approx(pixel["integratedVariance"])
    assert image.pixel_spacing == {"row": 0.5, "column": 0.5}
    image.pixel_spacing = None
    assert run_analysis(analysis, {"a": image}, {"r": roi})["status"] == "invalid"
    analysis["parameters"]["frequencyUnit"] = "pixel"
    assert run_analysis(analysis, {"a": image}, {"r": roi})["status"] == "ok"
    analysis["parameters"]["frequencyUnit"] = "invalid"
    assert run_analysis(analysis, {"a": image}, {"r": roi})["status"] == "invalid"
