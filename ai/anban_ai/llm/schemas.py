from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter


class Message(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    role: Literal["system", "user", "assistant"]
    content: str


class GenerationOptions(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True, allow_inf_nan=False)

    max_tokens: int | None = Field(default=None, gt=0, strict=True)
    temperature: float | None = Field(default=None, ge=0, le=2)


type Messages = list[Message | dict[str, str]]
MESSAGE_LIST = TypeAdapter(list[Message], config=ConfigDict(hide_input_in_errors=True))
type Usage = dict[str, int]


@dataclass(frozen=True)
class Metadata:
    request_id: str
    provider: str
    model: str
    finish_reason: str
    elapsed_ms: int
    usage: Usage | None


@dataclass(frozen=True)
class Generation[T]:
    data: T
    metadata: Metadata


@dataclass(frozen=True)
class StreamEvent:
    delta: str = ""
    metadata: Metadata | None = None
