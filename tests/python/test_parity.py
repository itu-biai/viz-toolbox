import pytest

from viz_toolbox.workspace import load_json, replay


@pytest.mark.parametrize("name", ["browser.workspace.json", "python.workspace.json"])
def test_python_replays_stored_results(parity_dir, name):
    workspace = load_json(parity_dir / name)
    replayed, differences = replay(workspace, [parity_dir, parity_dir.parent / "dicom"])
    assert differences == []
    assert replayed["software"]["runtime"] == "python"
    statuses = {analysis["id"]: analysis["results"]["status"] for analysis in replayed["analyses"]}
    expected_invalid = {"mismatch", "robust_ellipse"}
    assert all(statuses[key] == "invalid" for key in expected_invalid)
    assert all(status == "ok" for key, status in statuses.items() if key not in expected_invalid)
