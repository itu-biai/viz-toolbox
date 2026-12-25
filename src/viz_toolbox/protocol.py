"""Bind a protocol to the files of each case and run it over a cohort."""

import csv
import fnmatch
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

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


def run_protocol(protocol, cases, output):
    """Run a protocol over [(case, bindings)] and write workspaces, a CSV and a run record."""
    validate_protocol(protocol)
    output = Path(output)
    (output / "cases").mkdir(parents=True, exist_ok=True)
    rows = []
    record = {
        "protocolSha256": hashlib.sha256(json.dumps(protocol, sort_keys=True).encode()).hexdigest(),
        "software": software_record(),
        "started": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "cases": [],
    }
    for case, bindings in cases:
        images = load_case_images(protocol, bindings)
        workspace = compute(instantiate(protocol, images), images)
        path = output / "cases" / f"{case}.workspace.json"
        write_json(workspace, path)
        rows += scalar_rows(case, encode_numbers(workspace))
        record["cases"].append({
            "case": case,
            "workspace": str(path.relative_to(output)),
            "images": {
                role: {"path": str(binding["path"]), "sha256": images[role].sha256}
                for role, binding in bindings.items()
            },
        })
    with (output / "results.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["case", "analysis", "type", "image", "metric", "value"])
        writer.writerows(rows)
    write_json(record, output / "run.json")
    return record
