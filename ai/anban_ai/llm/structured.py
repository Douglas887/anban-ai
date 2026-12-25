"""Adapt API11 schemas for generation and validate answers against the original contract."""

import json
from copy import deepcopy
from typing import Any

from jsonschema import Draft202012Validator, SchemaError
from referencing import Registry
from referencing.jsonschema import DRAFT202012

from ..contracts import FORMATS, SERVICE

type Schema = dict[str, Any]
_WIRE_KEYS = {
    "type",
    "description",
    "enum",
    "pattern",
    "minimum",
    "maximum",
    "minItems",
    "maxItems",
}


class InvalidOutput(Exception):
    """The model returned malformed JSON or violated the requested schema."""


def _expand(schema: Schema, definitions: Schema, stack: tuple[str, ...] = ()) -> None:
    """Inline local references on a private copy, walking only schema positions."""
    if "$dynamicRef" in schema:
        raise ValueError("Dynamic schema references are unsupported")
    for child in DRAFT202012.subresources_of(schema):
        if isinstance(child, dict):
            _expand(child, definitions, stack)
    if "$ref" in schema:
        ref = schema.pop("$ref")
        if ref in stack or ref not in definitions:
            raise ValueError("Expected an acyclic local schema reference")
        target = deepcopy(definitions[ref])
        if not isinstance(target, dict):
            raise ValueError("Expected an object schema reference")
        _expand(target, definitions, (*stack, ref))
        if (target.keys() & schema.keys()) - {"description", "title"}:
            raise ValueError("Conflicting constraints on schema reference")
        schema.update(target | schema)


def _validator(schema: Schema) -> Draft202012Validator:
    return Draft202012Validator(schema, format_checker=FORMATS, registry=Registry())


def _nullable_branch(schema: Schema) -> Schema | None:
    """Pydantic represents nullable references as anyOf with one null branch."""
    if "type" not in schema and len(schema.get("anyOf", [])) == 2:
        first, second = schema["anyOf"]
        if first == {"type": "null"}:
            return second
        if second == {"type": "null"}:
            return first
    return None


def _strict(schema: Schema | bool | None) -> Schema:
    """Keep portable generation constraints. The local validator enforces the full schema."""
    if isinstance(schema, dict) and (branch := _nullable_branch(schema)) is not None:
        return {"anyOf": [_strict(branch), {"type": "null"}]}
    if not isinstance(schema, dict) or "type" not in schema:
        raise ValueError("Strict output requires explicit types")
    wire = {key: value for key, value in schema.items() if key in _WIRE_KEYS}
    if "const" in schema:
        wire["enum"] = [schema["const"]]
    if schema.get("format") in ("date", "date-time", "time"):
        wire["format"] = schema["format"]
    types = schema["type"]
    if "object" in types:
        properties = schema.get("properties", {})
        required = schema.get("required", [])
        if (
            schema.get("additionalProperties", False) is not False
            or "patternProperties" in schema
            or set(required) - properties.keys()
        ):
            raise ValueError("Strict output requires fixed object properties")
        fields = {}
        for key, child in properties.items():
            field = _strict(child)
            if key not in required and not _validator(child).is_valid(None):
                field = {"anyOf": [field, {"type": "null"}]}
            fields[key] = field
        wire.update(properties=fields, required=list(fields), additionalProperties=False)
    if "array" in types:
        wire["items"] = _strict(schema.get("items"))
    return wire


def _restore(value: Any, schema: Schema) -> None:
    """Remove only null placeholders introduced for non-nullable optional fields."""
    if (branch := _nullable_branch(schema)) is not None:
        _restore(value, branch)
    elif isinstance(value, list) and "array" in schema["type"]:
        for item in value:
            _restore(item, schema["items"])
    elif isinstance(value, dict) and "object" in schema["type"]:
        for key, child in schema.get("properties", {}).items():
            if key not in value:
                continue
            if (
                value[key] is None
                and key not in schema.get("required", [])
                and not _validator(child).is_valid(None)
            ):
                del value[key]
            else:
                _restore(value[key], child)


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate JSON key")
    return obj


class StructuredOutput:
    response_format: Schema | None

    def __init__(self, schema: Schema, mode: str):
        if mode not in ("json_schema", "json_object", "prompt") or not isinstance(schema, dict):
            raise ValueError("Invalid structured output configuration")
        try:
            Draft202012Validator.check_schema(schema)
            definitions = {
                f"#/components/schemas/{key}": value
                for key, value in SERVICE.components["schemas"].items()
            }
            definitions.update({f"#/$defs/{k}": v for k, v in schema.get("$defs", {}).items()})
            self._schema = deepcopy(schema)
            _expand(self._schema, definitions)
            self._wrapped = self._schema.get("type") != "object"
            wire = self._schema
            if self._wrapped:
                wire = {
                    "type": "object",
                    "properties": {"result": wire},
                    "required": ["result"],
                    "additionalProperties": False,
                }
            encoded = json.dumps(wire, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        except (SchemaError, TypeError, RecursionError):
            raise ValueError("Invalid structured output schema") from None
        self._validator = _validator(self._schema)
        self._strict = mode == "json_schema"
        self.instruction = "只输出符合约定的 JSON 对象，不要添加 Markdown 或解释。"
        self.response_format = None
        if self._strict:
            self.instruction += "缺失的可选字段使用 null。"
            self.response_format = {
                "type": "json_schema",
                "json_schema": {"name": "response", "strict": True, "schema": _strict(wire)},
            }
        else:
            self.instruction += f"按以下 JSON Schema 输出。\n{encoded}"
            if mode == "json_object":
                self.response_format = {"type": "json_object"}

    def parse(self, text: str) -> Any:
        try:
            value = json.loads(text, object_pairs_hook=_unique_object)
            # Python also accepts NaN, infinities, overflowing exponents and lone surrogates.
            json.dumps(value, allow_nan=False, ensure_ascii=False).encode()
            if self._wrapped:
                if not isinstance(value, dict) or value.keys() != {"result"}:
                    raise ValueError("Invalid wrapper")
                value = value["result"]
            if self._strict:
                _restore(value, self._schema)
            if self._validator.is_valid(value):
                return value
        except (ValueError, TypeError, RecursionError):
            pass
        # Never chain exceptions containing the model's output.
        raise InvalidOutput("模型输出不符合约定的 JSON 结构")
