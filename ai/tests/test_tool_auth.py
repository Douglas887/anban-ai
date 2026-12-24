import jwt
import pytest
from pydantic import ValidationError

from anban_ai.security import Settings


def test_tools_sign_for_each_task_with_independent_credentials(keys, monkeypatch):
    secret = "k" * 40
    settings = Settings(
        tools_base_url="http://127.0.0.1:3000",
        tools_allow_loopback_http=True,
        tools_service_secret=secret,
    )
    for now in (1000, 1201):
        monkeypatch.setattr("anban_ai.security.time", lambda current=now: current)
        claims = jwt.decode(
            settings.tools_token(),
            secret,
            algorithms=["HS256"],
            audience="anban-backend",
            issuer="anban-ai",
            options={"verify_exp": False},
        )
        assert claims["sub"] == "anban-ai"
        assert claims["iat"] == now and claims["exp"] == now + 120


@pytest.mark.parametrize(
    "options",
    [
        {"tools_allow_loopback_http": False},
        {"tools_base_url": "http://192.168.1.1:3000"},
        {"tools_base_url": "http://127.0.0.1.example.org"},
        {"tools_service_secret": "s" * 40},
        {"tools_service_secret": "t" * 40},
        {"tools_service_secret": "short"},
        {"tools_service_token": "static"},
    ],
)
def test_reject_unsafe_callback_config(keys, options):
    args = dict(
        tools_base_url="http://127.0.0.1:3000",
        tools_allow_loopback_http=True,
        tools_service_secret="k" * 40,
    )
    with pytest.raises(ValidationError):
        Settings(**(args | options))
