"""Tests for provider-resilience extension, models.base.json, and settings.base.json."""
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_provider_models_and_compaction_overrides():
    models = json.loads((ROOT / "pi" / "profile" / "models.base.json").read_text(encoding="utf-8"))
    openrouter_models = {m["id"]: m for m in models["providers"]["openrouter"]["models"]}
    for model_id in ("openai/gpt-6.2-astra", "openai/gpt-6.2-sol"):
        assert model_id in openrouter_models
        assert openrouter_models[model_id]["contextWindow"] == 1050000
        assert openrouter_models[model_id]["maxTokens"] == 128000

    openrouter_overrides = models["providers"]["openrouter"]["modelOverrides"]
    for model_id in (
        "google/gemini-4-argon",
        "google/gemini-4-carbon",
        "google/gemini-4-hydrogen",
        "google/gemini-4-neon",
    ):
        assert openrouter_overrides[model_id] == {"maxTokens": 65536}

    vertex_models = models["providers"].get("google-vertex", {}).get("modelOverrides", {})
    assert "xhigh" not in vertex_models.get("gemini-4-hydrogen", {}).get("thinkingLevelMap", {})

    settings = json.loads((ROOT / "pi" / "profile" / "settings.base.json").read_text(encoding="utf-8"))
    compaction_overrides = settings["compaction"]["modelOverrides"]
    for model_id in (
        "openrouter/google/gemini-4-argon",
        "openrouter/google/gemini-4-carbon",
        "openrouter/google/gemini-4-hydrogen",
        "openrouter/google/gemini-4-neon",
        "google-vertex/gemini-4-argon",
        "google-vertex/gemini-4-carbon",
        "google-vertex/gemini-4-hydrogen",
        "google-vertex/gemini-4-neon",
    ):
        assert compaction_overrides[model_id] == {"reserveTokens": 200000}
