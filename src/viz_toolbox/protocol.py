"""Bind a protocol to the files of each case and run it over a cohort."""

import csv
import fnmatch
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

from .cohort import write_summary, write_table
from .dicom import read_dicom
from .geometry import resolve_selection
from .io import read_image
from .workspace import (
    SCHEMA_VERSION,
    WORKSPACE_FORMAT,
    WorkspaceError,
    compute,
    encode_numbers,
    software_record,
    validate_protocol,
    validate_workspace,
    write_json,
)


def cases_from_directory(protocol, root):
    """One case per subdirectory. Each role pattern must match exactly one entry."""
    cases = []
    for case_dir in sorted(p for p in Path(root).iterdir() if p.is_dir()):
        names = sorted(p.name for p in case_dir.iterdir())
        bindings = {}
        for role in protocol["roles"]:
            pattern = role.get("pattern") or f"{role['id']}.*"
            matches = fnmatch.filter(names, pattern.split("/")[0])
            if len(matches) != 1:
                raise WorkspaceError(
                    f"Case {case_dir.name}: role {role['id']} pattern {pattern!r} matched {len(matches)} entries."
                )
            bindings[role["id"]] = {"path": case_dir / matches[0]}
        cases.append((case_dir.name, bindings))
    return cases


def cases_from_manifest(protocol, manifest):
    """Read a CSV with columns case, role, path and an optional frame column."""
    manifest = Path(manifest)
    role_ids = {role["id"] for role in protocol["roles"]}
    cases = {}
    with manifest.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            if row["role"] not in role_ids:
                raise WorkspaceError(f"Manifest row names unknown role {row['role']}.")
            path = Path(row["path"])
            binding = {"path": path if path.is_absolute() else manifest.parent / path}
            if row.get("frame"):
                binding["frame"] = int(row["frame"])
            case = cases.setdefault(row["case"], {})
            if row["role"] in case:
                raise WorkspaceError(f"Case {row['case']} binds role {row['role']} twice.")
            case[row["role"]] = binding
    for case, bindings in cases.items():
        missing = role_ids - set(bindings)
        if missing:
            raise WorkspaceError(f"Case {case} has no file for roles {sorted(missing)}.")
    return sorted(cases.items())


def instantiate(protocol, images):
    """Create an exact-case workspace from a protocol and role-keyed LoadedImages."""
    first_role = protocol["roles"][0]["id"]
    selections = []
    for selection in protocol.get("selections", []):
        anchor = images[selection.get("relativeTo") or first_role]
        selections.append(resolve_selection(selection, anchor.width, anchor.height, anchor.pixel_spacing))
    workspace = {
        "format": WORKSPACE_FORMAT,
        "schemaVersion": SCHEMA_VERSION,
        "software": software_record(),
        "images": [images[role["id"]].record() for role in protocol["roles"]],
        "selections": selections,
        "analyses": [{**analysis, "results": None} for analysis in protocol.get("analyses", [])],
    }
    return validate_workspace(workspace)


def load_case_images(protocol, bindings):
    images = {}
    for role in protocol["roles"]:
        binding = bindings[role["id"]]
        frame = binding.get("frame", role.get("frame", 0))
        image = read_image(binding["path"], role["id"], frame)
        if role.get("pixelSpacing") and not image.pixel_spacing:
            image.pixel_spacing = role["pixelSpacing"]
        image.apply_value_offset(role.get("valueOffset", 0))
        images[role["id"]] = image
    return images


def scalar_rows(case, workspace):
    """Long-format rows for every scalar result."""
    rows = []
    for analysis in workspace["analyses"]:
        results = analysis.get("results") or {}
        if results.get("status") != "ok":
            rows.append([case, analysis["id"], analysis["type"], "", "status", results.get("message", "invalid")])
            continue
        groups = list((results.get("perImage") or {}).items())
        if "pooled" in results:
            groups.append(("pooled", results["pooled"]))
        if isinstance(results.get("summary"), dict):
            groups.append(("summary", results["summary"]))
        groups += [(f"roi{index + 1}", anchor) for index, anchor in enumerate(results.get("anchors") or [])]
        for image, values in groups:
            for metric, value in values.items():
                if not isinstance(value, (list, dict)):
                    rows.append([case, analysis["id"], analysis["type"], image, metric, value])
    return rows


def load_frame(image, path, index, role):
    """Update a verified stack without rehashing the series on each slice."""
    if image.sources:
        path = Path(path) / image.sources[index]["name"]
    frame = read_dicom(path, 0 if image.sources else index)
    if frame["data"].shape != image.data.shape:
        raise WorkspaceError(f"{image.name}: frame dimensions changed.")
    image.frame = index
    image.data = frame["data"]
    image.unit = frame["unit"]
    image.bit_depth = frame["bit_depth"]
    image.pixel_spacing = frame["pixel_spacing"] or role.get("pixelSpacing")
    image.apply_value_offset(image.value_offset)


def run_protocol(protocol, cases, output, *, all_frames=False):
    """Run a protocol over [(case, bindings)] and write workspaces, a CSV and a run record."""
    validate_protocol(protocol)
    output = Path(output)
    (output / "cases").mkdir(parents=True, exist_ok=True)
    rows = []
    record = {
        "protocolSha256": hashlib.sha256(json.dumps(protocol, sort_keys=True).encode()).hexdigest(),
        "software": software_record(),
        "started": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "allFrames": all_frames,
        "cases": [],
    }
    for case, bindings in cases:
        if not case or Path(case).name != case or case in (".", ".."):
            raise WorkspaceError("Case names must be single directory names.")
        initial = {key: {**value, "frame": 0} for key, value in bindings.items()} if all_frames else bindings
        images = load_case_images(protocol, initial)
        counts = {image.frame_count for image in images.values()}
        if all_frames and len(counts) != 1:
            raise WorkspaceError(f"Case {case}: all roles must have equal frame counts.")
        folder = output / "cases"
        if all_frames:
            folder /= case
            folder.mkdir(exist_ok=True)
        paths = []
        for index in range(next(iter(counts)) if all_frames else 1):
            if index:
                for role in protocol["roles"]:
                    key = role["id"]
                    load_frame(images[key], bindings[key]["path"], index, role)
            workspace = compute(instantiate(protocol, images), images)
            name = f"{index:05d}" if all_frames else case
            path = folder / f"{name}.workspace.json"
            write_json(workspace, path)
            paths.append(str(path.relative_to(output)))
            for row in scalar_rows(case, encode_numbers(workspace)):
                rows.append([case, index, *row[1:]])
        record["cases"].append({
            "case": case,
            **({"workspaces": paths} if all_frames else {"workspace": paths[0]}),
            "images": {
                role: {"path": str(binding["path"]), "sha256": images[role].sha256}
                for role, binding in bindings.items()
            },
        })
    header = ["case", "frame", "analysis", "type", "image", "metric", "value"]
    write_table(output / "results.csv", header if all_frames else header[:1] + header[2:],
                rows if all_frames else ([row[0], *row[2:]] for row in rows))
    write_summary(output, rows)
    write_json(record, output / "run.json")
    return record
