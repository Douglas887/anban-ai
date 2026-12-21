"""Validate short-lived API11 Access links and prepare images without persisting data."""

import asyncio
import io
from dataclasses import dataclass, field
from datetime import datetime
from time import time

import httpx
from PIL import Image, ImageOps

from .errors import ServiceError, denied
from .llm.errors import ModelError
from .security import TaskGrant

MAX_IMAGES = 10
FILE_LIMIT = 10 * 1024 * 1024
TOTAL_LIMIT = 40 * 1024 * 1024
MIME = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}


def _oversized() -> ServiceError:
    return ServiceError(413, 15002, "图片数量或大小超限")


def _unsupported() -> ServiceError:
    return ServiceError(415, 15004, "文件须为可读取的静态 JPEG、PNG 或 WebP 图片")


def _png(data: bytes, mime: str) -> bytes:
    try:
        with Image.open(io.BytesIO(data), formats=[MIME[mime]]) as source:
            if source.width * source.height > 16_000_000:
                raise _oversized()
            if getattr(source, "is_animated", False):
                raise _unsupported()
            image = ImageOps.exif_transpose(source).convert("RGB")
            image.info.clear()
            result = io.BytesIO()
            image.save(result, format="PNG")
            return result.getvalue()
    except Image.DecompressionBombError:
        raise _oversized() from None
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombWarning):
        raise _unsupported() from None


def _url(link: dict, hosts: frozenset[str]) -> httpx.URL:
    try:
        url = httpx.URL(link["url"])
        host = url.host
    except (httpx.InvalidURL, UnicodeError, ValueError):
        raise denied() from None
    if (
        url.scheme != "https"
        or host not in hosts
        or url.port is not None
        or url.userinfo
        or url.fragment
        or "\\" in link["url"]
    ):
        raise denied()
    return url


async def _download(
    transport: httpx.AsyncBaseTransport, url: httpx.URL, budget: int
) -> tuple[bytes, str]:
    # Direct transport keeps signed URLs out of HTTPX access logs and never follows redirects.
    request = httpx.Request("GET", url, headers={"Accept-Encoding": "identity"})
    try:
        async with asyncio.timeout(10):
            response = await transport.handle_async_request(request)
            try:
                if response.status_code in {401, 403, 410}:
                    raise denied()
                if response.status_code != 200:
                    raise ModelError("unavailable")
                mime = response.headers.get("content-type", "").split(";")[0].strip().lower()
                if (
                    mime not in MIME
                    or response.headers.get("content-encoding", "identity") != "identity"
                ):
                    raise _unsupported()
                buf = bytearray()
                async for chunk in response.aiter_bytes():
                    if len(buf) + len(chunk) > budget:
                        raise _oversized()
                    buf.extend(chunk)
                return bytes(buf), mime
            finally:
                await response.aclose()
    except (httpx.HTTPError, TimeoutError):
        raise ModelError("unavailable") from None


@dataclass(frozen=True)
class ImageBatch:
    urls: tuple[httpx.URL, ...] = field(repr=False)
    expires: float

    @classmethod
    def prepare(cls, links: list[dict], hosts: frozenset[str], context: dict) -> "ImageBatch":
        if len(links) > MAX_IMAGES:
            raise _oversized()
        urls = tuple(_url(link, hosts) for link in links)
        expires = min(datetime.fromisoformat(item["expires_at"]).timestamp() for item in links)
        if expires <= max(time(), datetime.fromisoformat(context["now"]).timestamp()):
            raise denied()
        return cls(urls, expires)

    async def read(
        self, transport: httpx.AsyncBaseTransport, grant: TaskGrant, task_id: str
    ) -> list[bytes]:
        images = []
        used = encoded = 0
        for url in self.urls:
            grant.check(task_id, [])
            if time() >= self.expires:
                raise denied()
            data, mime = await _download(transport, url, min(FILE_LIMIT, TOTAL_LIMIT - used))
            used += len(data)
            png = await asyncio.to_thread(_png, data, mime)
            encoded += len(png)
            if encoded > TOTAL_LIMIT:
                raise _oversized()
            images.append(png)
        grant.check(task_id, [])
        if time() >= self.expires:
            raise denied()
        return images
