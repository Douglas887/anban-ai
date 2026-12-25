from anban_ai.errors import ServiceError


class ModelError(ServiceError):
    """Only stable categories may leave the HTTP adapter."""

    def __init__(self, kind: str, *, retryable: bool = False, retry_after: float | None = None):
        if kind == "timeout":
            super().__init__(504, 20004, "AI 推理超时")
        else:
            super().__init__(503, 20001, "AI 能力暂不可用")
        self.kind = kind
        self.retryable = retryable
        self.retry_after = retry_after
