import csv

import numpy as np
import pytest

from helpers import FIXTURES
from viz_toolbox import run_analysis, run_protocol, replay
from viz_toolbox.cohort import cohort_rows
from viz_toolbox.io import LoadedImage
from viz_toolbox.workspace import load_json, WorkspaceError


def test_paired_stats_use_intersecting_frames_and_equal_case_weight():
    rows = [
        [case, frame, "quality", "quality", role, "ssim", value]
        for case, frame, left, right in [("A", 0, 0.4, 0.2), ("A", 1, 0.6, 0.4),
                                         ("B", 0, 0.9, 0.1), ("B", 1, 0.2, None)]
        for role, value in [("a", left), ("b", right)]
    ]
    contrast = list(cohort_rows(rows))[-1]
    assert contrast[3:6] == ["a", "b", 2]
    assert contrast[6] == pytest.approx(0.5)
    assert contrast[-2:] == pytest.approx([0.2, 0.8])


@pytest.mark.parametrize("filename", ["enhanced_ct.dcm", "series"])
def test_all_frames_replay(tmp_path, filename):
    root = FIXTURES / "dicom"
    case = {"ct": {"path": root / filename}}
    protocol = dict(format="viz-toolbox-protocol", schemaVersion=1, roles=[{"id": "ct"}],
                    selections=[], analyses=[dict(id="s", type="statistics", images=["ct"],
                                                 parameters={}, selections={})])
    result = run_protocol(protocol, [("patient", case)], tmp_path, all_frames=True)
    paths = result["cases"][0]["workspaces"]
    assert len(paths) == 3
    for index, path in enumerate(paths):
        ws = load_json(tmp_path / path)
        assert ws["images"][0]["frame"] == index
        assert replay(ws, [root])[1] == []
    with (tmp_path / "results.csv").open() as stream:
        assert {row["frame"] for row in csv.DictReader(stream)} == {"0", "1", "2"}
    protocol["roles"].append({"id": "single"})
    case["single"] = {"path": root / "ct_padding.dcm"}
    with pytest.raises(WorkspaceError, match="equal frame counts"):
        run_protocol(protocol, [("patient", case)], tmp_path, all_frames=True)


def test_mask_intersects_roi():
    images = {key: LoadedImage(key, key, np.array([values]), "0"*64, "TIFF", 32)
              for key, values in {"mask": [0, 1, 255, np.nan, 1], "data": [1, 2, 4, 8, 16]}.items()}
    result = run_analysis(dict(type="masked-statistics", reference="mask", images=["data"],
                               selections={"roi": "r"}, parameters={}), images,
                          {"r": dict(shape="rect", x=0, y=0, w=4, h=1)})
    assert result["perImage"]["data"]["mean"] == 3
