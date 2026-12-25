import json
import shutil
from pathlib import Path

import pytest

from viz_toolbox.cli import main
from viz_toolbox.workspace import WorkspaceError, load_json, load_workspace_images, replay, validate_workspace


DICOM = Path(__file__).resolve().parents[1] / "fixtures" / "dicom"


def test_changed_file_is_rejected(parity_dir, tmp_path):
    for path in parity_dir.iterdir():
        shutil.copy(path, tmp_path / path.name)
    data = bytearray((tmp_path / "noisy.tif").read_bytes())
    data[-1] ^= 1
    (tmp_path / "noisy.tif").write_bytes(bytes(data))
    with pytest.raises(WorkspaceError, match="SHA-256 differs"):
        replay(load_json(tmp_path / "python.workspace.json"), [tmp_path, DICOM])


def test_renamed_file_is_found_by_hash(parity_dir, tmp_path):
    for path in parity_dir.iterdir():
        shutil.copy(path, tmp_path / ("renamed-" + path.name if path.name == "smooth.tif" else path.name))
    _, differences = replay(load_json(tmp_path / "python.workspace.json"), [tmp_path, DICOM])
    assert differences == []


def test_validation_rejects_dangling_selection(parity_dir):
    workspace = load_json(parity_dir / "python.workspace.json")
    workspace["analyses"][0]["selections"]["roi"] = "missing"
    with pytest.raises(WorkspaceError, match="names selection missing"):
        validate_workspace(workspace)


def test_cli_replay_reports_differences(parity_dir, tmp_path, capsys):
    workspace = load_json(parity_dir / "python.workspace.json")
    assert main(["replay", str(parity_dir / "python.workspace.json"), "--images", str(parity_dir), str(DICOM)]) == 0
    workspace["analyses"][0]["results"]["perImage"]["noisy"]["psnr"] += 0.5
    changed = tmp_path / "changed.json"
    changed.write_text(json.dumps(workspace))
    assert main(["replay", str(changed), "--images", str(parity_dir), str(DICOM),
                 "--output", str(tmp_path / "out.json")]) == 1
    assert "DIFFERS analyses[quality].results.perImage.noisy.psnr" in capsys.readouterr().out
    assert load_json(tmp_path / "out.json")["software"]["runtime"] == "python"


def test_bundle_collects_workspace_and_images(parity_dir, tmp_path):
    assert main(["bundle", str(parity_dir / "python.workspace.json"), "--images", str(parity_dir), str(DICOM),
                 "--output", str(tmp_path / "bundle")]) == 0
    names = sorted(path.name for path in (tmp_path / "bundle" / "images").iterdir())
    assert names == ["a.dcm", "b.dcm", "c.dcm", "ct_padding.dcm", "enhanced_ct.dcm",
                     "integer.png", "noisy.tif", "reference.tif", "rival.tif", "smooth.tif"]
    assert (tmp_path / "bundle" / "README.txt").exists()


def test_value_offset_shifts_values_before_analysis(parity_dir):
    workspace = load_json(parity_dir / "python.workspace.json")
    record = next(image for image in workspace["images"] if image["name"] == "integer.png")
    plain = load_workspace_images(workspace, [parity_dir, DICOM])[record["id"]]
    record["valueOffset"] = -32768
    shifted = load_workspace_images(workspace, [parity_dir, DICOM])[record["id"]]
    assert (shifted.data == plain.data - 32768).all()
    assert shifted.record()["valueOffset"] == -32768
