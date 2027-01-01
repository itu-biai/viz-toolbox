import csv

import numpy as np
import pytest
import tifffile

from viz_toolbox.cli import main
from viz_toolbox.protocol import cases_from_directory, cases_from_manifest, run_protocol
from viz_toolbox.workspace import WorkspaceError, load_json, replay

from helpers import PROTOCOL

def make_cohort(root, sizes):
    rng = np.random.default_rng(5)
    for index, size in enumerate(sizes):
        case = root / f"case{index + 1}"
        case.mkdir(parents=True)
        reference = rng.uniform(0, 100, (size, size)).astype(np.float32)
        tifffile.imwrite(case / f"p{index}_ref.tif", reference)
        tifffile.imwrite(case / f"p{index}_recon.tif", (reference + rng.normal(0, 3, reference.shape)).astype(np.float32))
    return root


def test_cohort_run_writes_replayable_workspaces(tmp_path):
    cohort = make_cohort(tmp_path / "cohort", [48, 64])
    record = run_protocol(PROTOCOL, cases_from_directory(PROTOCOL, cohort), tmp_path / "out")
    assert [case["case"] for case in record["cases"]] == ["case1", "case2"]
    workspace = load_json(tmp_path / "out" / "cases" / "case2.workspace.json")
    half = next(selection for selection in workspace["selections"] if selection["id"] == "half")
    assert half["w"] == 32 and "units" not in half
    centre = next(selection for selection in workspace["selections"] if selection["id"] == "centre")
    assert (centre["x"], centre["w"]) == (22, 20)
    _, differences = replay(workspace, [cohort / "case2"])
    assert differences == []
    with (tmp_path / "out" / "results.csv").open() as handle:
        rows = list(csv.DictReader(handle))
    psnr_rows = [row for row in rows if row["metric"] == "psnr"]
    assert len(psnr_rows) == 2 and all(float(row["value"]) > 20 for row in psnr_rows)
    assert any(row["metric"] == "roiCount" for row in rows)


def test_manifest_binding_and_ambiguous_patterns(tmp_path):
    cohort = make_cohort(tmp_path / "cohort", [32])
    (cohort / "case1" / "extra_ref.tif").write_bytes((cohort / "case1" / "p0_ref.tif").read_bytes())
    with pytest.raises(WorkspaceError, match="matched 2 entries"):
        cases_from_directory(PROTOCOL, cohort)
    manifest = tmp_path / "cohort.csv"
    manifest.write_text("case,role,path\nA,reference,cohort/case1/p0_ref.tif\nA,recon,cohort/case1/p0_recon.tif\n")
    cases = cases_from_manifest(PROTOCOL, manifest)
    assert cases[0][0] == "A"
    assert main(["run", str(tmp_path / "protocol.json"), "--manifest", str(manifest),
                 "--output", str(tmp_path / "out")]) == 2
    (tmp_path / "protocol.json").write_text(__import__("json").dumps(PROTOCOL))
    assert main(["run", str(tmp_path / "protocol.json"), "--manifest", str(manifest),
                 "--output", str(tmp_path / "out")]) == 0


def test_robustness_results_become_long_rows():
    from viz_toolbox.protocol import scalar_rows
    workspace = {"analyses": [{"id": "r", "type": "roi-robustness", "results": {
        "status": "ok", "summary": {"reversed": 1, "anchors": 2},
        "anchors": [{"x": 3, "status": "reversed", "margins": [0.1, -0.1]}, {"x": 9, "status": "baseline_tie"}]}}]}
    rows = scalar_rows("case1", workspace)
    assert ["case1", "r", "roi-robustness", "summary", "reversed", 1] in rows
    assert ["case1", "r", "roi-robustness", "roi1", "status", "reversed"] in rows
    assert ["case1", "r", "roi-robustness", "roi2", "x", 9] in rows
    assert not any(row[4] == "margins" for row in rows)


def test_same_named_files_survive_bundle(tmp_path):
    from viz_toolbox.io import read_image
    from viz_toolbox.workspace import software_record, write_json

    records = []
    for index in range(2):
        path = tmp_path / "input" / str(index) / "slice.tif"
        path.parent.mkdir(parents=True)
        tifffile.imwrite(path, np.full((8, 8), index, dtype=np.float32))
        records.append(read_image(path, str(index)).record())
    workspace = dict(format="viz-toolbox-workspace", schemaVersion=1, software=software_record(),
                     images=records, selections=[], analyses=[])
    source = tmp_path / "case.json"
    write_json(workspace, source)
    assert main(["bundle", str(source), "--images", str(tmp_path / "input"),
                 "--output", str(tmp_path / "bundle")]) == 0
    assert replay(workspace, [tmp_path / "bundle/images"])[1] == []
