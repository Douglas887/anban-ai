from pathlib import Path
from typing import Any

import yaml
from jsonschema import Draft202012Validator, FormatChecker

API_DIR = Path(__file__).resolve().parents[2] / "docs" / "api"
PROTOCOL_VERSION = "1.0"
FORMATS = FormatChecker()


class Contract:
    """Keep local OpenAPI references resolvable when validating one operation."""

    def __init__(self, filename: str):
        spec = yaml.safe_load((API_DIR / filename).read_text(encoding="utf-8"))
        self.paths = spec["paths"]
        self.components = spec["components"]

    def validator(self, schema: dict[str, Any]) -> Draft202012Validator:
        return Draft202012Validator(
            {"components": self.components, **schema}, format_checker=FORMATS
        )

    def request(self, path: str) -> Draft202012Validator:
        body = self.paths[path]["post"]["requestBody"]
        return self.validator(body["content"]["application/json"]["schema"])

    def response(self, path: str, method: str, status: str = "200") -> Draft202012Validator:
        response = self.paths[path][method]["responses"][status]
        return self.validator(response["content"]["application/json"]["schema"])


SERVICE = Contract("openapi-ai-service.yaml")
TOOLS = Contract("openapi-ai-tools.yaml")
TOOL_NAMES = frozenset(
    branch["properties"]["tool_name"]["const"]
    for branch in TOOLS.components["schemas"]["Invoke"]["oneOf"]
)
