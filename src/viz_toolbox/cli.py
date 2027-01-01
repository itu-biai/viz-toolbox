"""Command line interface: viz-toolbox replay | run | validate | bundle."""

import argparse
import shutil
import sys
from pathlib import Path

from .protocol import cases_from_directory, cases_from_manifest, run_protocol
from .workspace import (
    PROTOCOL_FORMAT,
    ImageLocator,
    WorkspaceError,
    load_json,
    replay,
    validate_protocol,
    validate_workspace,
    write_json,
)

BUNDLE_README = """This folder reopens a viz-toolbox workspace in the browser.

1. Open https://viz.biailab.com/workspace/ (or a local build of the site).
2. Choose "Import workspace" and select {workspace}.
3. When asked, choose "Reopen images" and select every file in images/.

Files are hashed and decoded in the browser. Nothing is uploaded.
The browser recomputes each analysis and reports whether it matches the
numbers stored in the workspace.
"""


def _replay(args):
    workspace = load_json(args.workspace)
    replayed, differences = replay(workspace, args.images)
    if args.output:
        write_json(replayed, args.output)
        print(f"Wrote {args.output}")
    for path, expected, actual in differences:
        print(f"DIFFERS {path}: stored {expected}, replayed {actual}")
    checked = sum(1 for analysis in workspace["analyses"] if analysis.get("results") is not None)
    if differences:
        print(f"{len(differences)} values differ beyond tolerance.")
        return 1
    print(f"Replayed {len(workspace['analyses'])} analyses; {checked} stored results agree.")
    return 0


def _run(args):
    protocol = validate_protocol(load_json(args.protocol))
    cases = (
        cases_from_manifest(protocol, args.manifest)
        if args.manifest
        else cases_from_directory(protocol, args.cases)
    )
    record = run_protocol(protocol, cases, args.output, all_frames=args.all_frames)
    print(f"Ran {len(record['cases'])} cases into {args.output}")
    return 0


def _validate(args):
    document = load_json(args.file)
    if document.get("format") == PROTOCOL_FORMAT:
        validate_protocol(document)
    else:
        validate_workspace(document)
    print(f"{args.file} is a valid {document['format']} document.")
    return 0


def _bundle(args):
    workspace = validate_workspace(load_json(args.workspace))
    output = Path(args.output)
    (output / "images").mkdir(parents=True, exist_ok=True)
    locator = ImageLocator(args.images)
    names = {}
    for record in workspace["images"]:
        sources = record.get("sources") or [record]
        for source in sources:
            name = Path(source["name"]).name
            digest = source["sha256"]
            if name in ("", ".", ".."):
                raise WorkspaceError("Each bundled file needs a filename.")
            if name.casefold() in names and names[name.casefold()] != digest:
                name = f"{digest}_{name}"
            names[name.casefold()] = digest
            destination = output / "images" / name
            if destination.exists():
                if locator.hash_of(destination) != digest:
                    raise WorkspaceError(f"Bundle already contains a different {name}.")
                continue
            shutil.copy2(locator.find(source["name"], digest), destination)
    name = Path(args.workspace).name
    write_json(workspace, output / name)
    (output / "README.txt").write_text(BUNDLE_README.format(workspace=name), encoding="utf-8")
    print(f"Wrote browser bundle to {output}")
    return 0


def build_parser():
    parser = argparse.ArgumentParser(prog="viz-toolbox", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    replay_parser = commands.add_parser("replay", help="verify and recompute a workspace")
    replay_parser.add_argument("workspace")
    replay_parser.add_argument("--images", nargs="+", required=True, help="directories holding the source files")
    replay_parser.add_argument("--output", help="write the replayed workspace here")
    replay_parser.set_defaults(handler=_replay)

    run_parser = commands.add_parser("run", help="run a protocol over a cohort")
    run_parser.add_argument("protocol")
    source = run_parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--cases", help="directory with one subdirectory per case")
    source.add_argument("--manifest", help="CSV with columns case, role, path and optional frame")
    run_parser.add_argument("--output", required=True)
    run_parser.add_argument("--all-frames", action="store_true", help="measure all slices in index order")
    run_parser.set_defaults(handler=_run)

    validate_parser = commands.add_parser("validate", help="check a workspace or protocol")
    validate_parser.add_argument("file")
    validate_parser.set_defaults(handler=_validate)

    bundle_parser = commands.add_parser("bundle", help="collect a workspace and its images for the browser")
    bundle_parser.add_argument("workspace")
    bundle_parser.add_argument("--images", nargs="+", required=True)
    bundle_parser.add_argument("--output", required=True)
    bundle_parser.set_defaults(handler=_bundle)
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        return args.handler(args)
    except (WorkspaceError, ValueError, ImportError, FileNotFoundError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
