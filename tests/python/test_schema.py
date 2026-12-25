import json

import pytest
from jsonschema import Draft202012Validator
from referencing import Registry, Resource

from viz_toolbox.workspace import encode_numbers

from helpers import PARITY, PROTOCOL, ROOT

SCHEMAS = {name: json.loads((ROOT / "schema" / name).read_text()) for name in
           ("workspace.schema.json", "protocol.schema.json")}
REGISTRY = Registry().with_resources(
    (schema["$id"], Resource.from_contents(schema)) for schema in SCHEMAS.values()
).with_resources(
    (name, Resource.from_contents(schema)) for name, schema in SCHEMAS.items()
)


def validator(name):
    Draft202012Validator.check_schema(SCHEMAS[name])
    return Draft202012Validator(SCHEMAS[name], registry=REGISTRY)


@pytest.mark.parametrize("name", ["python.workspace.json", "browser.workspace.json"])
def test_parity_workspaces_follow_schema(name):
    validator("workspace.schema.json").validate(json.loads((PARITY / name).read_text()))


def test_protocol_follows_schema():
    validator("protocol.schema.json").validate(encode_numbers(PROTOCOL))
