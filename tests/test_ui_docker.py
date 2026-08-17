"""Runs the UI's full test gate (vitest, typecheck, build) inside a
standalone container — the containerized equivalent of running
`npm run test && npm run typecheck && npm run build` by hand, for whoever
doesn't have (or doesn't trust) a local Node toolchain matching CI's.

Plain `docker build`/`docker run` rather than docker-compose on purpose:
one container, no peers, no shared network, driven programmatically by
this test rather than a human typing `docker compose up` — Compose's whole
value proposition (declarative multi-service orchestration) doesn't apply
here, and it would add a dependency (the `docker compose` plugin,
versioned separately from Docker itself) for no benefit.

Fixtures live in this file rather than a sibling conftest.py on purpose:
this is the only test in this directory, and a `tests/conftest.py` would be
the sole conftest.py anywhere in the repo with no package (`__init__.py`)
above it — computing the same bare pytest-internal identity ("tests.conftest")
that `elt/tests/conftest.py` also resolves to once `elt/tests/__init__.py`
exists (needed there for its own tests' relative imports), which pytest's
plugin manager refuses to register twice. Keeping everything in the one test
module avoids that collision entirely rather than fighting pytest's
import-mode machinery for a two-fixture file.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

IMAGE_TAG = "dxb-ui-tests:pytest"


@pytest.fixture(scope="session")
def repo_root() -> Path:
    return Path(__file__).resolve().parent.parent


@pytest.fixture(scope="session", autouse=True)
def require_docker():
    # Skips this session's docker-marked tests with a clear reason rather
    # than failing outright — a machine without Docker access (or without
    # the daemon running) shouldn't break `uv run pytest -q` for everything
    # else in the repo.
    if shutil.which("docker") is None:
        pytest.skip("docker CLI not found — skipping container-based tests", allow_module_level=True)
    probe = subprocess.run(["docker", "info"], capture_output=True, timeout=10)
    if probe.returncode != 0:
        pytest.skip("docker daemon not reachable — skipping container-based tests", allow_module_level=True)


@pytest.mark.docker
def test_ui_test_gate_passes_in_container(repo_root: Path):
    build = subprocess.run(
        ["docker", "build", "-f", "tests/ui/Dockerfile", "-t", IMAGE_TAG, "."],
        cwd=repo_root,
        capture_output=True,
        text=True,
        timeout=600,
    )
    assert build.returncode == 0, (
        f"docker build failed:\n--- stdout ---\n{build.stdout}\n--- stderr ---\n{build.stderr}"
    )

    run = subprocess.run(
        ["docker", "run", "--rm", IMAGE_TAG],
        capture_output=True,
        text=True,
        timeout=300,
    )
    assert run.returncode == 0, (
        "UI test gate failed inside the container (vitest/typecheck/build "
        f"— see output):\n--- stdout ---\n{run.stdout}\n--- stderr ---\n{run.stderr}"
    )
