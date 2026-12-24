import os
from pathlib import Path
from typing import Literal

import yaml
from dotenv import dotenv_values
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, SecretStr, TypeAdapter, field_validator

ENV_FILE = Path(__file__).resolve().parents[2] / ".env"


class Provider(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        hide_input_in_errors=True,
        str_strip_whitespace=True,
        allow_inf_nan=False,
        frozen=True,
    )

    name: str = Field(min_length=1)
    base_url: HttpUrl
    model: str = Field(min_length=1)
    api_key: SecretStr
    structured_mode: Literal["json_schema", "json_object", "prompt"] = "json_object"
    token_parameter: Literal["max_completion_tokens", "max_tokens"] = "max_completion_tokens"
    timeout_seconds: float = Field(default=60, gt=0)
    max_retries: int = Field(default=2, ge=0, le=2)
    supports_temperature: bool = True
    stream_usage: bool = False

    @field_validator("base_url")
    @classmethod
    def require_https(cls, url: HttpUrl) -> HttpUrl:
        if url.scheme != "https" or url.username or url.password or url.query or url.fragment:
            raise ValueError("请填写不含凭证、查询参数或片段的 HTTPS 模型地址")
        return url


def load_provider(env_file: Path = ENV_FILE) -> Provider | None:
    env = {**dotenv_values(env_file, interpolate=False), **os.environ}
    if not TypeAdapter(bool).validate_python(env.get("AI_LLM_ENABLED", False)):
        return None
    name = env.get("AI_LLM_PROVIDER") or "openai"
    path = env_file.parent / (env.get("AI_LLM_CONFIG") or "config/providers.yaml")
    try:
        config = yaml.safe_load(path.read_text(encoding="utf-8"))
        values = dict(config["providers"][name])
        key_env = values.pop("api_key_env")
    except (OSError, KeyError, TypeError, ValueError, yaml.YAMLError):
        raise ValueError("请检查 AI_LLM_CONFIG、AI_LLM_PROVIDER 和供应商配置") from None
    if (
        not isinstance(key_env, str)
        or not key_env.isidentifier()
        or key_env.upper()
        in {
            "AI_SERVICE_SECRET",
            "AI_TASK_SECRET",
            "AI_TOOLS_SERVICE_TOKEN",
            "AI_TOOLS_SERVICE_SECRET",
        }
    ):
        raise ValueError("api_key_env 应指定独立的供应商密钥变量")
    key = (env.get(key_env) or "").strip()
    if not key or not key.isascii() or not key.isprintable():
        raise ValueError(f"请设置有效的 {key_env}")
    if "name" in values or "api_key" in values:
        raise ValueError("请仅通过 api_key_env 指定密钥来源")
    return Provider(name=name, api_key=key, **values)
