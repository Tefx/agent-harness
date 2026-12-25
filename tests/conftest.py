import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def isolated_harness(tmp_path: Path) -> tuple[Path, Path, Path, dict]:
    root = tmp_path / "harness"
    root.mkdir()
    for name in ("agents", "mcp", "pi", "scripts", "skills"):
        shutil.copytree(ROOT / name, root / name, ignore=shutil.ignore_patterns("__pycache__"))
    for name in ("agents.yaml", "models.yaml"):
        shutil.copyfile(ROOT / name, root / name)
    home = tmp_path / "home"
    home.mkdir()
    pi = home / "alternate-pi"
    return root, home, pi, {"PATH": os.environ["PATH"], "HOME": str(home), "PI_OFFLINE": "1",
                            "PI_CODING_AGENT_DIR": str(pi), "LARVA_HOME": str(home / ".larva"),
                            "PYTHONDONTWRITEBYTECODE": "1"}


def _pi_package() -> Path | None:
    candidates = [Path(os.environ[name]) for name in ("PI_PACKAGE_ROOT", "PI_NATIVE_PACKAGE") if os.environ.get(name)]
    installs = [Path.home() / ".pi/agent/install"]
    if pi := shutil.which("pi"):
        path = Path(pi).resolve()
        candidates.extend(path.parents[:3])
        installs.insert(0, path.parent.parent / "install")
    for install in installs:
        if (version_file := install / "current-version").is_file():
            version = version_file.read_text().strip()
            candidates.append(install / "releases" / version / "node_modules/@earendil-works/pi-coding-agent")
    return next((path.resolve() for path in candidates if (path / "dist/index.js").is_file()), None)


@pytest.fixture(scope="session")
def node() -> str:
    binary = shutil.which("node")
    if binary is None:
        pytest.skip("Node is required for executable extension checks")
    # Resolve shim managers (mise/asdf/volta) under the real HOME so isolated-HOME
    # test subprocesses invoke the concrete Node binary instead of a shim.
    resolved = subprocess.check_output([binary, "-p", "process.execPath"], text=True, timeout=15).strip()
    return resolved if resolved and Path(resolved).is_file() else binary


@pytest.fixture(scope="session")
def native_pi() -> Path:
    package = _pi_package()
    if package is None:
        pytest.skip("Installed native Pi SDK required for extension loading")
    return package


@pytest.fixture
def run_node_harness(node, native_pi, tmp_path):
    node_dir = str(Path(node).parent)

    def run(name: str) -> None:
        home = tmp_path / "home"
        home.mkdir()
        path = os.pathsep.join((node_dir, os.environ.get("PATH", os.defpath)))
        result = subprocess.run(
            [node, "--test", str(ROOT / "tests/harnesses" / name)], cwd=tmp_path,
            env={**os.environ, "PATH": path, "HOME": str(home), "PI_CODING_AGENT_DIR": str(home / ".pi/agent"),
                 "LARVA_HOME": str(home / ".larva"), "PI_PACKAGE_ROOT": str(native_pi), "PI_OFFLINE": "1"},
            text=True, capture_output=True, timeout=30,
        )
        assert result.returncode == 0, result.stdout + result.stderr
    return run


@pytest.fixture(scope="session")
def installed_npm_package():
    def resolve(name: str, entry: str) -> Path | None:
        for directory in (os.environ.get("PI_CODING_AGENT_DIR"), os.environ.get("LARVA_PI_BASE_AGENT_DIR"),
                          Path.home() / ".pi/agent"):
            if directory:
                package = Path(directory) / "npm/node_modules" / name
                if (package / entry).is_file():
                    return package.resolve()
        return None
    return resolve


@pytest.fixture(scope="session")
def larva_extension(installed_npm_package) -> Path:
    entry = "dist/pi-extension.js"
    if override := os.environ.get("LARVA_PI_EXTENSION"):
        path = Path(override).resolve()
        assert path.is_file(), f"Missing LARVA_PI_EXTENSION: {path}"
        return path
    package = installed_npm_package("pi-larva", entry)
    if package and (package / entry).is_file():
        ver = tuple(int(x) for x in json.loads((package / "package.json").read_text())["version"].split("-")[0].split(".")[:3])
        if ver >= (0, 13, 0):
            return package / entry
    pytest.skip("Install npm:pi-larva@^0.13.0 or set LARVA_PI_EXTENSION to its built extension")


@pytest.fixture(scope="session")
def larva_cli(larva_extension) -> Path:
    path = Path(os.environ.get("LARVA_CLI") or larva_extension.with_name("cli.mjs")).resolve()
    assert path.is_file(), f"Missing Larva CLI: {path}"
    return path
