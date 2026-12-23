"""Validate child extension declarations without freezing operator selections."""
import asyncio
import http.server
import json
import os
import subprocess
import threading
from pathlib import Path

import pytest

from scripts.build import NPM_PACKAGE, convert_mcp_servers_to_pi


ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "pi" / "larva" / "config.json"


def _package_name(entry: str | dict) -> str | None:
    source = entry if isinstance(entry, str) else entry.get("source")
    if not isinstance(source, str):
        return None
    match = NPM_PACKAGE.fullmatch(source)
    return match.group(1) if match else source


def test_subagent_runtime_sources_have_valid_shape_and_activation():
    config = json.loads(CONFIG.read_text(encoding="utf-8"))
    allowed_root_keys = {"default_persona", "switch_mode", "confirm_timeout_ms", "subagent", "gc"}
    assert {"default_persona", "switch_mode", "subagent"} <= set(config) <= allowed_root_keys
    assert config["default_persona"] == "general"
    assert config["switch_mode"] == "confirm"

    subagent = config["subagent"]
    assert isinstance(subagent, dict)
    allowed_subagent_keys = {
        "extension_sources",
        "root_session_spawn",
        "max_depth",
        "max_active_runs",
        "stall_alert_ms",
    }
    assert {"extension_sources"} <= set(subagent) <= allowed_subagent_keys
    if "root_session_spawn" in subagent:
        assert subagent["root_session_spawn"] in {"persona", "allow"}
    for limit_key in ("max_depth", "max_active_runs"):
        if limit_key in subagent:
            val = subagent[limit_key]
            assert isinstance(val, int) and not isinstance(val, bool) and 1 <= val <= 100
    sources = subagent["extension_sources"]
    assert isinstance(sources, list)
    assert all(isinstance(source, str) and source.strip() == source and source for source in sources)
    assert len(sources) == len(set(sources))
    assert {"pi-agent:extensions/required-skill-router", "pi-agent:extensions/provider-resilience"} <= set(sources)

    settings = json.loads((ROOT / "pi" / "profile" / "settings.base.json").read_text(encoding="utf-8"))
    raw_packages = {
        item if isinstance(item, str) else item["source"]
        for item in settings.get("packages", [])
    }
    npm_packages = {
        name for item in raw_packages if (name := _package_name(item)) is not None
    }
    for source in sources:
        if source.startswith("builtin:"):
            assert source in {"builtin:mcp", "builtin:codemode", "builtin:tool-search"}
        elif source.startswith("pi-agent:npm/node_modules/"):
            package = source.removeprefix("pi-agent:npm/node_modules/")
            assert package and package in npm_packages
        elif source.startswith("pi-agent:extensions/"):
            extension = ROOT / "pi" / source.removeprefix("pi-agent:")
            assert (extension / "index.ts").is_file() or extension.with_suffix(".ts").is_file()
        elif not Path(source).is_absolute():
            extension = (CONFIG.parent / source).resolve()
            assert extension.is_relative_to(ROOT)
            assert (extension / "index.ts").is_file()
        else:
            # External packages are operator-owned; do not inspect the live host.
            assert source in raw_packages


def test_native_conversion_preserves_explicit_exposure_and_exclusions():
    source = {
        "docs": {"command": "fixture", "excludeTools": ["doc_*"]},
        "custom": {"url": "https://example.invalid/mcp", "exposure": "hidden", "toolExposure": {"query": "direct"}, "enabled": False},
    }
    converted = convert_mcp_servers_to_pi(source)
    assert converted["docs"]["exposure"] == "deferred"
    assert converted["docs"]["toolExposure"] == {"doc_*": "hidden"}
    assert converted["custom"] == source["custom"]
    assert source["docs"] == {"command": "fixture", "excludeTools": ["doc_*"]}
    with pytest.raises(ValueError, match="unsupported transport|Unsupported MCP transport"):
        convert_mcp_servers_to_pi({"unsupported": {"type": "sse", "url": "https://example.invalid/sse"}})


def _start_loopback_llm():
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            if length:
                self.rfile.read(length)
            body = (
                'data: {"id":"fixture-1","object":"chat.completion.chunk","choices":[{"index":0,'
                '"delta":{"role":"assistant","content":"ok"},"finish_reason":null}]}\n\n'
                'data: {"id":"fixture-1","object":"chat.completion.chunk","choices":[{"index":0,'
                '"delta":{},"finish_reason":"stop"}]}\n\n'
                "data: [DONE]\n\n"
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


async def _run_worker(node, cli, cwd, env):
    process = await asyncio.create_subprocess_exec(
        node, str(cli), "mcp", cwd=cwd, env=env,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
    )

    async def request(seq, method, params):
        frame = {"jsonrpc": "2.0", "id": seq, "method": method, "params": params}
        process.stdin.write(json.dumps(frame).encode() + b"\n")
        while line := await asyncio.wait_for(process.stdout.readline(), timeout=20):
            response = json.loads(line)
            if response.get("id") == seq:
                assert "error" not in response, response
                return response["result"]
        pytest.fail(f"Larva exited before answering {method}")

    try:
        await request(1, "initialize", {"protocolVersion": "2025-03-26", "capabilities": {},
                                        "clientInfo": {"name": "fixture", "version": "1"}})
        process.stdin.write(b'{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
        tools = {tool["name"]: tool for tool in (await request(2, "tools/list", {}))["tools"]}
        assert "model" in tools["larva_subagent"]["inputSchema"]["properties"]
        result = await request(3, "tools/call", {"name": "larva_subagent", "arguments": {
            "persona_id": "worker", "task": "Reply ok.", "cwd": str(cwd), "wait_for_completion": True,
        }})
        assert not result.get("isError"), result
        assert result["structuredContent"]["status"] == "success", result
    finally:
        process.stdin.close()
        try:
            await asyncio.wait_for(process.wait(), timeout=10)
        except TimeoutError:
            process.kill()
            await process.wait()
            raise
    assert process.returncode == 0


@pytest.mark.parametrize("mode", ["main", "child"])
def test_managed_sources_load_native_pi_and_nunc_without_models(
    tmp_path, mode, node, native_pi, installed_npm_package, request,
):
    harness = ROOT / "tests/harnesses/native_mcp_loading.mjs"
    installed_nunc = installed_npm_package("pi-nunc", "dist/src/index.js")
    if installed_nunc is None:
        pytest.skip("installed npm:pi-nunc package required for executable loading fixture")
    home = tmp_path / "home"
    agent = home / ".pi/agent"
    fixture_nm = agent / "npm/node_modules"
    fixture_nm.mkdir(parents=True)
    (fixture_nm / "pi-nunc").symlink_to(installed_nunc.resolve())
    fixture_ext = agent / "extensions"
    fixture_ext.mkdir(parents=True)
    larva_config = json.loads(CONFIG.read_text())
    for source in larva_config["subagent"]["extension_sources"]:
        if source.startswith("pi-agent:extensions/"):
            ext_entry = ROOT / "pi" / source.removeprefix("pi-agent:")
            (fixture_ext / ext_entry.name).symlink_to(ext_entry)
    native = convert_mcp_servers_to_pi({
        "alpha": {
            "command": node,
            "args": [str(harness), "--server"],
            "directTools": ["direct_query"],
            "excludeTools": ["hidden_*"],
        },
        "beta": {
            "command": node,
            "args": [str(harness), "--server"],
            "toolExposure": {"direct_query": "direct"},
        },
    })
    (agent / "mcp.json").write_text(json.dumps({"mcpServers": native}))

    clean_env = {k: v for k, v in os.environ.items() if not k.startswith("LARVA_")}
    larva_home = tmp_path / "larva-home"
    larva_home.mkdir()
    captured_file = tmp_path / "captured-sources.json"

    if mode == "child":
        larva_cli = request.getfixturevalue("larva_cli")
        pi_bin_rel = json.loads((native_pi / "package.json").read_text())["bin"]["pi"]
        pi_cli_script = str((native_pi / pi_bin_rel).resolve())
        server = _start_loopback_llm()
        try:
            port = server.server_address[1]
            (agent / "models.json").write_text(json.dumps({
                "providers": {
                    "fixture": {
                        "baseUrl": f"http://127.0.0.1:{port}/v1",
                        "api": "openai-completions",
                        "apiKey": "fixture-key",
                        "models": [{
                            "id": "model",
                            "name": "Fixture Model",
                            "reasoning": False,
                            "input": ["text"],
                            "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0},
                            "contextWindow": 128000,
                            "maxTokens": 4096,
                        }],
                    }
                }
            }))
            profile = json.loads((ROOT / "pi/profile/settings.base.json").read_text())
            (agent / "settings.json").write_text(json.dumps({
                "defaultTools": profile["defaultTools"],
                "defaultProvider": "fixture",
                "defaultModel": "model",
            }))
            capture_ext = tmp_path / "capture-child.mjs"
            capture_ext.write_text(
                'import { writeFileSync } from "node:fs";\n'
                'export default function (pi) {\n'
                '  pi.on("session_start", () => {\n'
                '    if (process.env.CAPTURE_OUT) {\n'
                '      const parentTool = pi.getAllTools().find(t => t.name === "larva_parent");\n'
                '      writeFileSync(process.env.CAPTURE_OUT, JSON.stringify({\n'
                '        argv: process.argv,\n'
                '        agentDir: process.env.PI_CODING_AGENT_DIR,\n'
                '        parentModes: parentTool?.parameters?.properties?.mode?.enum ?? null,\n'
                '      }));\n'
                '    }\n'
                '  });\n'
                '}\n'
            )
            larva_config["default_persona"] = None
            larva_config["subagent"]["extension_sources"].append(str(capture_ext))
            (larva_home / "config.json").write_text(json.dumps(larva_config))
            persona_src = tmp_path / "persona-src"
            persona_src.mkdir()
            (persona_src / "worker.json").write_text(json.dumps({
                "id": "worker",
                "description": "Fixture worker persona.",
                "model": "fixture/model",
                "thinking": "off",
                "can_spawn": False,
                "tools": {},
                "prompt": "Reply ok.",
            }))
            mcp_env = {
                **clean_env,
                "HOME": str(home),
                "PI_CODING_AGENT_DIR": str(agent),
                "LARVA_HOME": str(larva_home),
                "LARVA_PI_BASE_AGENT_DIR": str(agent),
                "LARVA_PI_CLI_SCRIPT": pi_cli_script,
                "CAPTURE_OUT": str(captured_file),
                "PI_OFFLINE": "1",
            }
            put_res = subprocess.run(
                [node, str(larva_cli), "persona", "put", str(persona_src), "--json"],
                cwd=tmp_path, env=mcp_env, text=True, capture_output=True, timeout=30,
            )
            assert put_res.returncode == 0, put_res.stdout + put_res.stderr

            asyncio.run(_run_worker(node, larva_cli, tmp_path, mcp_env))
        finally:
            server.shutdown()
            server.server_close()

        assert captured_file.is_file(), "Larva child launch did not execute capture extension"
        captured = json.loads(captured_file.read_text())
        assert set(captured["parentModes"] or []) == {"report", "notify", "ask"}, captured
        extension_paths = [value for flag, value in zip(captured["argv"], captured["argv"][1:])
                           if flag == "-e" and value != str(capture_ext)]
        assert extension_paths, captured["argv"]
        assert Path(captured["agentDir"]).is_relative_to(larva_home)
        captured_file.write_text(json.dumps({"extension_paths": extension_paths}))

    command = [node, str(harness), str(native_pi), str(tmp_path),
               str(captured_file), str(ROOT / "pi/profile/settings.base.json"), mode]
    result = subprocess.run(
        command, cwd=tmp_path,
        env={**clean_env, "HOME": str(home), "PI_CODING_AGENT_DIR": str(agent),
             "LARVA_PI_BASE_AGENT_DIR": str(agent), "LARVA_HOME": str(larva_home), "PI_OFFLINE": "1"},
        text=True, capture_output=True, timeout=60,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    report = json.loads(result.stdout.strip().splitlines()[-1])
    assert report["status"] == "PASS"
    assert report["mode"] == mode
    assert "Nunc loads once" in report["observations"]
    assert "session-local memory CRUD and stale revision rejection" in report["observations"]
    assert "ordinary resource read" in report["observations"]
    print(result.stdout.strip())
