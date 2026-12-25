import json

import numpy as np
import pytest
from skimage.metrics import peak_signal_noise_ratio, structural_similarity

from viz_toolbox import metrics

from helpers import FIXTURES


@pytest.mark.parametrize("data_range,win_size", [(255, 7), (1000, 5), (3.5, 9)])
def test_psnr_and_ssim_match_scikit_image(data_range, win_size):
    rng = np.random.default_rng(win_size)
    reference = rng.uniform(0, data_range, (40, 52)).astype(np.float32)
    candidate = (reference + rng.normal(0, data_range / 30, reference.shape)).astype(np.float32)
    assert metrics.psnr(candidate, reference, data_range) == pytest.approx(
        peak_signal_noise_ratio(reference, candidate, data_range=data_range), rel=1e-9
    )
    assert metrics.ssim(candidate, reference, data_range, win_size) == pytest.approx(
        structural_similarity(reference, candidate, data_range=data_range, win_size=win_size), rel=1e-7
    )


def test_nan_pixels_are_excluded():
    reference = np.arange(256, dtype=np.float32).reshape(16, 16)
    candidate = reference + 1
    expected = metrics.psnr(candidate, reference, 255)
    candidate[0, 0] = np.nan
    assert metrics.psnr(candidate, reference, 255) == expected
    assert np.isfinite(metrics.ssim(candidate, reference, 255))


def test_physical_nps_matches_reference_fixture():
    fixture = json.loads((FIXTURES / "reference.json").read_text())["physicalNps"]
    patches = [np.array(patch) for patch in fixture["patches"]]
    for name, expected in fixture["cases"].items():
        result = metrics.nps_ensemble(
            patches, fixture["dx"], fixture["dy"], "plane" if name.startswith("plane") else "mean", name.endswith("hann")
        )
        np.testing.assert_allclose(result["nps"], expected["radial"], rtol=1e-9, atol=1e-12)
        assert result["integratedVariance"] == pytest.approx(expected["integratedVariance"], rel=1e-9)
        assert result["roiVariance"] == pytest.approx(expected["roiVariance"], rel=1e-9)
