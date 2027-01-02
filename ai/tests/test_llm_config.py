import pytest
import yaml

KEY = "local-only-test-secret"


@pytest.fixture
def env(tmp_path, monkeypatch):
    for key in ("AI_LLM_ENABLED", "AI_LLM_CONFIG", "AI_LLM_PROVIDER", "FIRST_KEY", "SECOND_KEY"):
        monkeypatch.delenv(key, raising=False)
    providers = {
        name: {
            "model": name,
            "api_key_env": name.upper() + "_KEY",
            "base_url": f"https://{name}.test/v1",
        }
        for name in ("first", "second")
    }
    (tmp_path / "models.yaml").write_text(yaml.safe_dump({"providers": providers}))
    path = tmp_path / ".env"
    path.write_text(
        "AI_LLM_ENABLED=true\nAI_LLM_PROVIDER=first\nAI_LLM_CONFIG=models.yaml\nFIRST_KEY=" + KEY
    )
    return path


def test_select_only_active_provider(env, monkeypatch):
    from anban_ai.llm.config import load_provider

    first = load_provider(env)
    assert first.name == first.model == "first"
    assert KEY not in repr(first)
    assert first.api_key.get_secret_value() == KEY
    monkeypatch.setenv("AI_LLM_PROVIDER", "second")
    with pytest.raises(ValueError, match="SECOND_KEY"):
        load_provider(env)
    monkeypatch.setenv("SECOND_KEY", "rotated")
    second = load_provider(env)
    assert second.name == second.model == "second"
    assert second.api_key.get_secret_value() == "rotated"


def test_disabled(tmp_path, env, monkeypatch):
    from anban_ai.llm.config import load_provider

    assert load_provider(tmp_path / "missing") is None
    monkeypatch.setenv("AI_LLM_ENABLED", "false")
    assert load_provider(env) is None


@pytest.mark.parametrize(
    "override",
    [
        {"base_url": "http://api.test/v1"},
        {"base_url": "https://secret@api.test/v1"},
        {"base_url": "https://api.test/v1?key=key"},
        {"model": "  "},
        {"structured_mode": "fake"},
        {"max_retries": 3},
        {"timeout_seconds": 0},
        {"api_key_env": "AI_TASK_SECRET"},
        {"api_key_env": "AI_TOOLS_SERVICE_TOKEN"},
        {"api_key_env": "AI_TOOLS_SERVICE_SECRET"},
    ],
)
def test_invalid_config(env, override):
    from anban_ai.llm.config import load_provider

    path = env.parent / "models.yaml"
    with env.open("a") as stream:
        stream.write("\nAI_TOOLS_SERVICE_TOKEN=outbound-only\nAI_TOOLS_SERVICE_SECRET=private\n")
    config = yaml.safe_load(path.read_text())
    config["providers"]["first"].update(override)
    path.write_text(yaml.safe_dump(config))
    with pytest.raises(ValueError) as error:
        load_provider(env)
    assert KEY not in str(error.value)


@pytest.mark.anyio
async def test_app_owns_client_and_enables_text_streaming(env, keys, monkeypatch, headers):
    import httpx

    from anban_ai.main import create_app

    monkeypatch.setenv("AI_LLM_ENABLED", "true")
    monkeypatch.setenv("AI_LLM_CONFIG", str(env.parent / "models.yaml"))
    monkeypatch.setenv("AI_LLM_PROVIDER", "first")
    monkeypatch.setenv("FIRST_KEY", KEY)
    app = create_app()
    async with app.router.lifespan_context(app):
        llm = app.state.llm
        assert llm.provider.name == "first"
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="https://ai.test"
        ) as http:
            response = await http.get("/internal/v1/capabilities", headers=headers())
            caps = response.json()["data"]
            assert {k for k, v in caps["capabilities"].items() if v} == {
                "text_chat",
                "streaming",
                "memory_extraction",
            }
            assert caps["block_types"] == ["text", "suggested_actions"]
            assert caps["max_context_tokens"] > 1
            assert (await http.get("/internal/v1/health", headers=headers())).json()["data"][
                "status"
            ] == "ready"
    assert llm.is_closed


def test_probe_mock_ignores_real_credentials(env, monkeypatch, capsys):
    from anban_ai.llm.probe import main

    monkeypatch.setenv("AI_LLM_PROVIDER", "invalid")
    assert main(["--mock"]) == 0
    output = capsys.readouterr().out
    assert all(name in output for name in ("text", "stream", "structured"))
    assert KEY not in output


def test_probe_live_requires_enabled(monkeypatch, capsys):
    from anban_ai.llm.probe import main

    monkeypatch.setenv("AI_LLM_ENABLED", "false")
    assert main(["--live", "--mode", "text"]) != 0
    assert "AI_LLM_ENABLED" in capsys.readouterr().err
