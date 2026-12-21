class ServiceError(Exception):
    def __init__(self, status: int, code: int, message: str):
        super().__init__(message)
        self.status = status
        self.code = code


def denied() -> ServiceError:
    return ServiceError(403, 20002, "任务或工具超出授权范围")


def bad_request() -> ServiceError:
    return ServiceError(400, 90001, "请求字段无效")
