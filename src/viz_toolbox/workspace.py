"""Load, validate, replay and compare workspace documents."""

import copy
import json
import math
import platform
import re
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from . import __version__
from .analysis import ANALYSIS_VERSION, DEFAULT_PARAMETERS, run_analysis
from .io import read_dicom_series, read_image, sha256_file

WORKSPACE_FORMAT = "viz-toolbox-workspace"
PROTOCOL_FORMAT = "viz-toolbox-protocol"
SCHEMA_VERSION = 1
DECODER_VERSION = 2
ID_PATTERN = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
HASH_PATTERN = re.compile(r"^[a-f0-9]{64}$")
SHAPE_FIELDS = {
    "rect": ("x", "y", "w", "h"),
    "ellipse": ("x", "y", "w", "h"),
    "polygon": (),
    "line": ("x0", "y0", "x1", "y1"),
}


class WorkspaceError(ValueError):
    pass


def software_record():
    return {
        "name": "viz-toolbox",
        "runtime": "python",
        "version": __version__,
        "analysisVersion": ANALYSIS_VERSION,
        "decoderVersion": DECODER_VERSION,
        "python": platform.python_version(),
        "numpy": np.__version__,
    }


def encode_numbers(value):
    """NaN becomes null and infinities become "inf" or "-inf"."""
    if isinstance(value, (float, np.floating)):
        value = float(value)
        if math.isnan(value):
            return None
        if math.isinf(value):
            return "inf" if value > 0 else "-inf"
        return value
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.ndarray):
        return encode_numbers(value.tolist())
    if isinstance(value, dict):
        return {key: encode_numbers(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [encode_numbers(item) for item in value]
    return value


def decode_number(value):
    if value is None:
        return float("nan")
    if value == "inf":
        return float("inf")
    if value == "-inf":
        return float("-inf")
    return value


def _fail(message):
    raise WorkspaceError(f"Invalid workspace: {message}")


def _check_id(value, what):
    if not isinstance(value, str) or not ID_PATTERN.match(value):
        _fail(f"{what} has an invalid id.")


def validate_selection(selection):
    _check_id(selection.get("id"), "A selection")
    if not selection.get("name"):
        _fail(f"selection {selection['id']} has no name.")
    shape = selection.get("shape")
    if shape not in SHAPE_FIELDS:
        _fail(f"selection {selection['id']} has an unknown shape.")
    for key in SHAPE_FIELDS[shape]:
        value = selection.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            _fail(f"selection {selection['id']} needs a numeric {key}.")
    if shape == "polygon":
        points = selection.get("points")
        if not isinstance(points, list) or len(points) < 3 or any(len(point) != 2 for point in points):
            _fail(f"polygon {selection['id']} needs at least three [x, y] points.")


def _validate_analyses(analyses, image_ids, selection_ids):
    seen = set()
    for analysis in analyses:
        _check_id(analysis.get("id"), "An analysis")
        if analysis["id"] in seen:
            _fail(f"analysis id {analysis['id']} is repeated.")
        seen.add(analysis["id"])
        if analysis.get("type") not in DEFAULT_PARAMETERS:
            _fail(f"analysis {analysis['id']} has unknown type {analysis.get('type')}.")
        if not isinstance(analysis.get("images"), list):
            _fail(f"analysis {analysis['id']} needs an image list.")
        for image_id in analysis["images"]:
            if image_id not in image_ids:
                _fail(f"analysis {analysis['id']} names image {image_id}.")
        reference = analysis.get("reference")
        if reference is not None and reference not in image_ids:
            _fail(f"analysis {analysis['id']} names reference {reference}.")
        if not isinstance(analysis.get("selections"), dict):
            _fail(f"analysis {analysis['id']} needs selection bindings.")
        for value in analysis["selections"].values():
            for selection_id in value if isinstance(value, list) else [value]:
                if selection_id is not None and selection_id not in selection_ids:
                    _fail(f"analysis {analysis['id']} names selection {selection_id}.")
        if not isinstance(analysis.get("parameters"), dict):
            _fail(f"analysis {analysis['id']} needs parameters.")


def _validate_selections(selections):
    ids = set()
    for selection in selections:
        validate_selection(selection)
        if selection["id"] in ids:
            _fail(f"selection id {selection['id']} is repeated.")
        ids.add(selection["id"])
    return ids


def validate_workspace(workspace):
    if not isinstance(workspace, dict) or workspace.get("format") != WORKSPACE_FORMAT:
        _fail("this is not a viz-toolbox workspace.")
    if workspace.get("schemaVersion") != SCHEMA_VERSION:
        _fail(f"schema version {workspace.get('schemaVersion')} is not supported.")
    if (workspace.get("software") or {}).get("name") != "viz-toolbox":
        _fail("software record is missing.")
    for key in ("images", "selections", "analyses"):
        if not isinstance(workspace.get(key), list):
            _fail(f"{key} must be a list.")
    image_ids = set()
    for image in workspace["images"]:
        _check_id(image.get("id"), "An image")
        if image["id"] in image_ids:
            _fail(f"image id {image['id']} is repeated.")
        image_ids.add(image["id"])
        if not HASH_PATTERN.match(str(image.get("sha256"))):
            _fail(f"image {image['id']} needs a SHA-256 hash.")
        if not isinstance(image.get("width"), int) or not isinstance(image.get("height"), int):
            _fail(f"image {image['id']} needs integer dimensions.")
    selection_ids = _validate_selections(workspace["selections"])
    _validate_analyses(workspace["analyses"], image_ids, selection_ids)
    return workspace


def validate_protocol(protocol):
    if not isinstance(protocol, dict) or protocol.get("format") != PROTOCOL_FORMAT:
        raise WorkspaceError("Invalid protocol: this is not a viz-toolbox protocol.")
    if protocol.get("schemaVersion") != SCHEMA_VERSION:
        raise WorkspaceError(f"Invalid protocol: schema version {protocol.get('schemaVersion')} is not supported.")
    roles = protocol.get("roles")
    if not isinstance(roles, list) or not roles:
        raise WorkspaceError("Invalid protocol: roles must be a non-empty list.")
    role_ids = set()
    for role in roles:
        _check_id(role.get("id"), "A role")
        role_ids.add(role["id"])
    for selection in protocol.get("selections", []):
        if selection.get("units", "pixel") not in ("pixel", "fraction", "mm"):
            raise WorkspaceError(f"Invalid protocol: selection {selection.get('id')} has unknown units.")
        if selection.get("relativeTo") and selection["relativeTo"] not in role_ids:
            raise WorkspaceError(f"Invalid protocol: selection {selection['id']} is relative to an unknown role.")
    selection_ids = _validate_selections(protocol.get("selections", []))
    _validate_analyses(protocol.get("analyses", []), role_ids, selection_ids)
    return protocol


def load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(document, path):
    Path(path).write_text(json.dumps(encode_numbers(document), indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


class ImageLocator:
    """Finds files by name and SHA-256 hash under one or more directories."""

    def __init__(self, directories):
        self.by_name = {}
        self.files = []
        self._hashes = {}
        for directory in directories:
            for path in sorted(Path(directory).rglob("*")):
                if path.is_file():
                    self.files.append(path)
                    self.by_name.setdefault(path.name, []).append(path)

    def hash_of(self, path):
        if path not in self._hashes:
            self._hashes[path] = sha256_file(path)
        return self._hashes[path]

    def find(self, name, sha256):
        for path in self.by_name.get(name, []):
            if self.hash_of(path) == sha256:
                return path
        for path in self.files:
            if self.hash_of(path) == sha256:
                return path
        found = self.by_name.get(name)
        if found:
            raise WorkspaceError(f"{name} was found but its SHA-256 differs from the workspace. Use the exact original file.")
        raise WorkspaceError(f"{name} ({sha256[:12]}) was not found in the image directories.")


def load_workspace_images(workspace, directories):
    """Load every image in the workspace, verifying hashes and geometry."""
    locator = ImageLocator(directories)
    images = {}
    for record in workspace["images"]:
        frame = record.get("frame", 0)
        if record.get("sources"):
            paths = [locator.find(source["name"], source["sha256"]) for source in record["sources"]]
            image = read_dicom_series(paths, record["id"], frame, record["name"])
            if [source["sha256"] for source in image.sources] != [s["sha256"] for s in record["sources"]]:
                raise WorkspaceError(f"Series {record['name']} sorts into a different order than recorded.")
        else:
            image = read_image(locator.find(record["name"], record["sha256"]), record["id"], frame)
            image.name = record["name"]
        if image.sha256 != record["sha256"]:
            raise WorkspaceError(f"{record['name']} does not match its recorded SHA-256.")
        if (image.width, image.height) != (record["width"], record["height"]):
            raise WorkspaceError(
                f"{record['name']} decoded to {image.width}×{image.height}, "
                f"but the workspace records {record['width']}×{record['height']}."
            )
        if image.pixel_spacing is None and record.get("pixelSpacing"):
            image.pixel_spacing = record["pixelSpacing"]
        image.apply_value_offset(record.get("valueOffset", 0))
        image.example = bool(record.get("example"))
        images[record["id"]] = image
    return images


def compute(workspace, images):
    """Return a copy of the workspace with every analysis recomputed in Python."""
    result = copy.deepcopy(workspace)
    selections = {selection["id"]: selection for selection in result["selections"]}
    for record in result["images"]:
        image = images[record["id"]]
        for key, value in image.record().items():
            if key not in ("id", "name", "example"):
                record[key] = value
    for analysis in result["analyses"]:
        analysis["results"] = run_analysis(analysis, images, selections)
    result["software"] = software_record()
    result["created"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    return result


def _close(expected, actual, rtol, atol):
    expected = decode_number(expected)
    actual = decode_number(actual)
    if isinstance(expected, float) and math.isnan(expected):
        return isinstance(actual, float) and math.isnan(actual)
    if math.isinf(expected) or math.isinf(actual):
        return expected == actual
    return abs(actual - expected) <= max(atol, rtol * abs(expected))


def _is_number(value):
    return value is None or value in ("inf", "-inf") or (
        isinstance(value, (int, float)) and not isinstance(value, bool)
    )


def compare_results(expected, actual, rtol=1e-5, atol=1e-5, path="results"):
    """List (path, expected, actual) for every value that differs beyond tolerance."""
    differences = []
    if isinstance(expected, dict) and isinstance(actual, dict):
        for key in sorted(set(expected) | set(actual)):
            if key not in expected or key not in actual:
                differences.append((f"{path}.{key}", expected.get(key, "<missing>"), actual.get(key, "<missing>")))
            else:
                differences += compare_results(expected[key], actual[key], rtol, atol, f"{path}.{key}")
    elif isinstance(expected, list) and isinstance(actual, list):
        if len(expected) != len(actual):
            differences.append((f"{path}.length", len(expected), len(actual)))
        else:
            for index, (a, b) in enumerate(zip(expected, actual)):
                differences += compare_results(a, b, rtol, atol, f"{path}[{index}]")
    elif _is_number(expected) and _is_number(actual):
        if not _close(expected, actual, rtol, atol):
            differences.append((path, expected, actual))
    elif expected != actual:
        differences.append((path, expected, actual))
    return differences


def compare_workspaces(expected, actual, rtol=1e-5, atol=1e-5):
    differences = []
    actual_by_id = {analysis["id"]: analysis for analysis in actual["analyses"]}
    for analysis in expected["analyses"]:
        if analysis.get("results") is None:
            continue
        other = actual_by_id.get(analysis["id"], {}).get("results")
        differences += compare_results(
            analysis["results"], encode_numbers(other), rtol, atol, f"analyses[{analysis['id']}].results"
        )
    return differences


def replay(workspace, directories):
    """Verify, decode and recompute a workspace. Returns (replayed, differences)."""
    validate_workspace(workspace)
    images = load_workspace_images(workspace, directories)
    replayed = compute(workspace, images)
    return replayed, compare_workspaces(workspace, replayed)
