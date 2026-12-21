import json

import pytest
from jsonschema import Draft202012Validator

from anban_ai.llm.structured import InvalidOutput, StructuredOutput

ANALYSIS = {"$ref": "#/components/schemas/Analysis"}
MEMORIES = {"type": "array", "items": {"$ref": "#/components/schemas/MemoryInput"}}


def test_strict_api11_nested_objects_allow_null_placeholders_only_on_optional_fields():
    spec = StructuredOutput(ANALYSIS, "json_schema")
    assert spec.response_format["type"] == "json_schema"
    strict = spec.response_format["json_schema"]
    assert strict["strict"] is True
    schema = strict["schema"]
    assert "JSON" in spec.instruction
    assert "$ref" not in json.dumps(schema)
    assert schema["additionalProperties"] is False
    assert schema["required"] == ["class", "followup", "suggestion"]
    wire = Draft202012Validator(schema)
    memory = {"category": "music", "content": "piano"}
    answer = {"class": "preference", "followup": None, "suggestion": memory}
    assert not wire.is_valid(answer)
    answer["suggestion"] = {**memory, "valid_until": None}
    assert wire.is_valid(answer)
    assert spec.parse(json.dumps(answer)) == {"class": "preference", "suggestion": memory}
    for bad in ({"extra": 1}, {"valid_until": "wrong-date"}, {"content": None}):
        with pytest.raises(InvalidOutput):
            spec.parse(json.dumps({**answer, "suggestion": {**answer["suggestion"], **bad}}))


@pytest.mark.parametrize("mode", ["json_schema", "json_object", "prompt"])
def test_array_result_validates_each_item_and_rejects_extra_wrapper_data(mode):
    spec = StructuredOutput(MEMORIES, mode)
    if mode == "json_schema":
        schema = spec.response_format["json_schema"]["schema"]
        assert schema["properties"]["result"]["type"] == "array"
    else:
        assert spec.response_format == ({"type": "json_object"} if mode == "json_object" else None)
        assert all(word in spec.instruction for word in ("JSON", "result", "valid_until"))
        assert "$ref" not in spec.instruction
    assert spec.parse('{"result":[]}') == []
    for bad in ("[]", "{}", '{"result":[],"extra":1}', '{"result":[{}]}'):
        with pytest.raises(InvalidOutput):
            spec.parse(bad)


def test_strict_inline_keeps_explicit_null_and_validates_original_constraints():
    schema = {
        "type": "object",
        "properties": {
            "note": {"type": ["string", "null"]},
            "items": {"type": "array", "items": {"type": "integer"}, "uniqueItems": True},
        },
        "required": ["items"],
    }
    spec = StructuredOutput(schema, "json_schema")
    assert "uniqueItems" not in json.dumps(spec.response_format)
    assert spec.parse('{"note":null,"items":[1]}') == {"note": None, "items": [1]}
    with pytest.raises(InvalidOutput):
        spec.parse('{"note":null,"items":[1,1]}')
    assert schema["required"] == ["items"]


def test_nested_inline_nullable_definition_preserves_explicit_null():
    schema = {
        "type": "object",
        "$defs": {"Details": ANALYSIS},
        "properties": {
            "details": {"anyOf": [{"$ref": "#/$defs/Details"}, {"type": "null"}]},
        },
    }
    spec = StructuredOutput(schema, "json_schema")
    assert "$ref" not in json.dumps(spec.response_format)
    assert spec.parse('{"details":null}') == {"details": None}
    assert spec.parse('{"details":{"class":"time","followup":null}}') == {
        "details": {"class": "time"}
    }
    assert spec.parse("{}") == {}


def test_validation_does_not_drop_undeclared_keys_permitted_by_original_schema():
    spec = StructuredOutput({"type": "object"}, "json_schema")
    assert spec.parse('{"note":null}') == {"note": None}


@pytest.mark.parametrize("mode", ["json_schema", "json_object", "prompt"])
def test_rejects_recursive_schema_and_unsupported_mode(mode):
    with pytest.raises(ValueError):
        StructuredOutput({"$defs": {"loop": {"$ref": "#/$defs/loop"}}}, mode)
    with pytest.raises(ValueError):
        StructuredOutput(ANALYSIS, "unsupported")


@pytest.mark.parametrize("mode", ["json_object", "prompt"])
def test_non_strict_modes_preserve_contract_optionals_and_open_ended_fields(mode):
    spec = StructuredOutput({"$ref": "#/components/schemas/Card"}, mode)
    data = {"operation": "preview", "fields": {"name": "music"}}
    assert spec.parse(json.dumps(data)) == data
    with pytest.raises(InvalidOutput):
        spec.parse(json.dumps({**data, "preview_id": None}))


@pytest.mark.parametrize(
    "text",
    [
        "private",
        '{"result":"private"}',
        '{"result":1,"result":2}',
        '{"result":NaN}',
        '{"result":Infinity}',
        '{"result":1e999}',
    ],
)
def test_invalid_output_does_not_expose_model_text(text):
    spec = StructuredOutput({"type": "number"}, "json_schema")
    assert spec.parse('{"result":0}') == 0
    with pytest.raises(InvalidOutput) as error:
        spec.parse(text)
    assert "private" not in str(error.value)
    assert error.value.__context__ is None


@pytest.mark.parametrize(
    "schema",
    [
        {"type": "invalid"},
        {"$ref": "#/components/schemas/Missing"},
        {"type": "array", "items": {"$ref": "https://example.org/external"}},
        {"type": "object", "not": {"$ref": "file:///example"}},
        {"type": "object", "additionalProperties": True},
    ],
)
def test_invalid_or_unrepresentable_strict_schema_fails_before_generation(schema):
    with pytest.raises(ValueError):
        StructuredOutput(schema, "json_schema")
