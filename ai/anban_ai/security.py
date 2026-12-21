from datetime import date
from pathlib import Path
from time import time
from typing import Self

import jwt
from pydantic import BaseModel, Field, HttpUrl, SecretStr, ValidationError, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from .contracts import TOOL_NAMES
from .errors import ServiceError, denied


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="AI_",
        env_file=Path(__file__).resolve().parents[1] / ".env",
        env_file_encoding="utf-8",
        extra="ignore",  # Model profiles share the service's dotenv file.
        hide_input_in_errors=True,
    )

    service_secret: SecretStr
    task_secret: SecretStr
    issuer: str = "anban-backend"
    caller: str = "anban-backend"
    audience: str = "anban-ai"
    tools_base_url: str = ""
    tools_service_token: SecretStr = SecretStr("")
    timetable_model: str = ""
    timetable_image_hosts: str = ""
    chat_vision_model: str = ""
    chat_image_hosts: str = ""

    @property
    def chat_hosts(self) -> frozenset[str]:
        return frozenset(
            host.strip().lower() for host in self.chat_image_hosts.split(",") if host.strip()
        )

    @property
    def image_hosts(self) -> frozenset[str]:
        return frozenset(
            host.strip().lower() for host in self.timetable_image_hosts.split(",") if host.strip()
        )

    @model_validator(mode="after")
    def validate_keys(self) -> Self:
        keys = [self.service_secret.get_secret_value(), self.task_secret.get_secret_value()]
        if keys[0] == keys[1] or any(len(key.strip().encode()) < 32 for key in keys):
            raise ValueError("AI_SERVICE_SECRET 和 AI_TASK_SECRET 需不同且各至少 32 字节")
        if not all(value.strip() for value in [self.issuer, self.caller, self.audience]):
            raise ValueError("服务身份配置不能为空")
        token = self.tools_service_token.get_secret_value()
        if self.tools_base_url or token:
            url = HttpUrl(self.tools_base_url)
            if (
                url.scheme != "https"
                or url.username
                or url.password
                or url.query is not None
                or url.fragment is not None
                or not token
                or token in keys
                or not token.isascii()
                or not token.isprintable()
                or " " in token
            ):
                raise ValueError("API12 需同时配置 HTTPS 服务地址和独立出站凭证")
        return self

    def _decode(self, token: str, key: SecretStr) -> dict:
        return jwt.decode(
            token,
            key.get_secret_value(),
            algorithms=["HS256"],
            audience=self.audience,
            issuer=self.issuer,
            options={"require": ["iss", "aud", "sub", "exp"]},
        )

    def verify_service(self, authorization: str) -> None:
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() == "bearer" and token:
            try:
                if self._decode(token, self.service_secret)["sub"] == self.caller:
                    return
            except jwt.ExpiredSignatureError:
                raise ServiceError(401, 10001, "服务凭证已过期") from None
            except (jwt.InvalidTokenError, ValueError, TypeError, OverflowError):
                pass
        raise ServiceError(401, 10004, "服务凭证无效")

    def verify_task(self, token: str) -> "TaskGrant":
        try:
            claims = self._decode(token, self.task_secret)
            return TaskGrant(token=token, **claims)
        except (jwt.InvalidTokenError, ValidationError, ValueError, TypeError, OverflowError):
            raise denied() from None


class TaskGrant(BaseModel, frozen=True):
    token: str = Field(repr=False, exclude=True)
    task_id: str
    sub: str
    grant_version: int = Field(strict=True, gt=0)
    exp: int = Field(strict=True)
    tools: frozenset[str]
    metrics: frozenset[str] = frozenset()
    start_date: date | None = None
    end_date: date | None = None
    allow_details: bool = Field(default=False, strict=True)

    @model_validator(mode="after")
    def validate_scope(self) -> Self:
        if not self.task_id.strip() or not self.sub.strip() or not self.tools <= TOOL_NAMES:
            raise ValueError("任务主体或工具范围无效")
        if self.start_date and self.end_date and self.start_date > self.end_date:
            raise ValueError("授权起止日期无效")
        return self

    def check(self, task_id: str, tools: list[str]) -> None:
        if time() >= self.exp or task_id != self.task_id or not self.tools.issuperset(tools):
            raise denied()

    def check_range(self, args: dict) -> None:
        if "metric" in args and args["metric"] not in self.metrics:
            raise denied()
        if args.get("include_details") and not self.allow_details:
            raise denied()
        for key in ("date", "start_date", "end_date"):
            if key in args:
                day = date.fromisoformat(args[key])
                if (self.start_date and day < self.start_date) or (
                    self.end_date and day > self.end_date
                ):
                    raise denied()

    def check_health(self, health: dict) -> None:
        self.check_range({"date": health["day"]})
        for value in health["values"]:
            self.check_range({"metric": value["metric"]})
