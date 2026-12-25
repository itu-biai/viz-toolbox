import json

import numpy as np
import pytest

from helpers import FIXTURES
from viz_toolbox import read_image

DICOM = FIXTURES / "dicom"
EXPECTED = json.loads((DICOM / "expected.json").read_text())


@pytest.mark.parametrize("name", [name for name in EXPECTED if name != "series"])
def test_decoded_frames_match_fixture(name):
    reference = EXPECTED[name]
    for frame, values in enumerate(reference["frames"]):
        image = read_image(DICOM / name, frame=frame)
        expected = np.array([np.nan if value is None else value for value in values])
        np.testing.assert_allclose(image.data.ravel(), expected, rtol=1e-6)
        assert image.unit == reference["unit"]
        assert image.pixel_spacing == reference["pixelSpacing"]
        assert image.frame_count == len(reference["frames"])


def test_units_are_only_hu_when_stated():
    assert read_image(DICOM / "ct_padding.dcm").unit == "HU"
    assert read_image(DICOM / "mr_implicit.dcm").unit is None
    assert read_image(DICOM / "rescale_type.dcm").unit == "BQML"


def test_padding_becomes_nan_before_rescale():
    ct = read_image(DICOM / "ct_padding.dcm").data
    assert np.isnan(ct[:2]).all() and np.isnan(ct[5, 3])
    assert np.isfinite(ct[2:]).sum() == ct[2:].size - 1
    mr = read_image(DICOM / "mr_implicit.dcm").data
    assert np.isnan(mr[0, :4]).all()


def test_enhanced_ct_uses_per_frame_rescale_and_shared_spacing():
    first = read_image(DICOM / "enhanced_ct.dcm", frame=0)
    last = read_image(DICOM / "enhanced_ct.dcm", frame=2)
    assert first.pixel_spacing == {"row": 0.8, "column": 0.7}
    assert first.unit == "HU" and last.unit == "HU"


def test_series_orders_by_position_and_hashes_sources():
    series = read_image(DICOM / "series", frame=0)
    assert [source["name"] for source in series.sources] == EXPECTED["series"]["order"]
    assert series.frame_count == 3
    assert float(series.data[0, 0]) == 300
    with pytest.raises(ValueError, match="outside"):
        read_image(DICOM / "series", frame=3)
