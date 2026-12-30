"""deploy/deploy.sh against real git repositories and a fake `docker`.

The fake records every call and answers the few questions the script asks, so
these tests check what would happen to production, and in which order, without
a daemon or a server.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "deploy" / "deploy.sh"

FAKE_DOCKER = """#!/usr/bin/env bash
echo "$*" >> "$FAKE/calls"
case "$*" in
  *"exec -T -e SINCE="*) if [ -s "$FAKE/syncs" ]; then head -1 "$FAKE/syncs"; sed -i.bak 1d "$FAKE/syncs"; else echo 0; fi ;;
  *"ps -q"*) echo "container" ;;
  *"State.StartedAt"*) echo "2026-12-30T17:43:42Z" ;;
  *"State.Health"*) cat "$FAKE/health" ;;
  *"run --rm -T migrate"*) exit "$(cat "$FAKE/migrate_exit")" ;;
esac
"""


class Server:
    def __init__(self, tmp: Path):
        self.fake = tmp / "fake"
        self.dev = tmp / "dev"
        self.path = tmp / "server"
        origin = tmp / "origin.git"
        (self.fake / "bin").mkdir(parents=True)
        docker = self.fake / "bin" / "docker"
        docker.write_text(FAKE_DOCKER)
        docker.chmod(0o755)
        self.answer(syncs="", health="healthy", migrate_exit="0")

        self.git("init", "-q", "--bare", "-b", "master", str(origin), cwd=tmp)
        self.git("clone", "-q", str(origin), str(self.dev), cwd=tmp)
        (self.dev / "deploy").mkdir()
        shutil.copy(SCRIPT, self.dev / "deploy" / "deploy.sh")
        self.first = self.push("elt/code.py", "1")
        self.git("clone", "-q", str(origin), str(self.path), cwd=tmp)

    def git(self, *args: str, cwd: Path) -> str:
        identity = [
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.com",
            "-c",
            "commit.gpgsign=false",
        ]
        return subprocess.run(
            ["git", *identity, *args],
            cwd=cwd,
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()

    def push(self, file: str, content: str, *, to: str = "master") -> str:
        (self.dev / file).parent.mkdir(exist_ok=True)
        (self.dev / file).write_text(content)
        self.git("add", ".", cwd=self.dev)
        self.git("commit", "-qm", f"change {file}", cwd=self.dev)
        self.git("push", "-q", "origin", f"HEAD:{to}", cwd=self.dev)
        return self.git("rev-parse", "HEAD", cwd=self.dev)

    def answer(self, **files: str) -> None:
        for name, content in files.items():
            (self.fake / name).write_text(content)

    def deploy(self, command: str, **env: str) -> subprocess.CompletedProcess[str]:
        (self.fake / "calls").write_text("")
        return subprocess.run(
            [str(self.path / "deploy" / "deploy.sh")],
            check=False,
            env={
                **os.environ,
                "PATH": f"{self.fake / 'bin'}:{os.environ['PATH']}",
                "FAKE": str(self.fake),
                "SSH_ORIGINAL_COMMAND": command,
                "POLL_SECONDS": "1",
                "SYNC_WAIT_SECONDS": "3",
                "HEALTH_WAIT_SECONDS": "1",
                **env,
            },
            capture_output=True,
            text=True,
            timeout=30,
        )

    def calls(self, part: str = "") -> list[str]:
        return [c for c in (self.fake / "calls").read_text().splitlines() if part in c]

    def head(self) -> str:
        return self.git("rev-parse", "HEAD", cwd=self.path)


@pytest.fixture
def server(tmp_path: Path) -> Server:
    return Server(tmp_path)


def test_first_deploy_builds_migrates_then_replaces_everything(server: Server):
    result = server.deploy(server.first)
    assert result.returncode == 0, result.stderr
    build, migrate, up = (
        server.calls(p)[0] for p in (" build ", " run --rm", " up -d")
    )
    assert build.endswith("migrate api mcp ui elt")
    assert up.endswith("up -d --no-build api mcp ui elt")
    everything = server.calls()
    assert everything.index(build) < everything.index(migrate) < everything.index(up)
    assert server.calls("nginx -s reload")
    assert not server.calls("remove-orphans")


def test_elt_is_left_alone_when_its_code_did_not_change(server: Server):
    server.deploy(server.first)
    server.answer(
        syncs="1\n1\n1\n1\n1\n1\n"
    )  # a sync is running, and it does not matter
    sha = server.push("ui/page.ts", "2")
    result = server.deploy(sha)
    assert result.returncode == 0, result.stderr
    assert server.head() == sha
    assert server.calls(" up -d")[0].endswith("api mcp ui")


def test_waits_for_a_running_sync_before_touching_elt(server: Server):
    server.answer(syncs="1\n1\n")
    result = server.deploy(server.first)
    assert result.returncode == 0, result.stderr
    assert "Waiting" in result.stdout
    assert len(server.calls("SINCE=2026-12-30T17:43:42Z")) == 3


def test_gives_up_without_changing_anything_if_the_sync_does_not_end(server: Server):
    server.deploy(server.first)
    server.answer(syncs="1\n" * 20)
    result = server.deploy(server.push("elt/code.py", "2"))
    assert result.returncode == 1
    assert "still running" in result.stderr
    assert server.head() == server.first
    assert not server.calls(" build ") and not server.calls(" up -d")


def test_failed_migration_leaves_the_old_containers_serving(server: Server):
    server.answer(migrate_exit="1")
    result = server.deploy(server.first)
    assert result.returncode == 1
    assert "previous version is still running" in result.stderr
    assert not server.calls(" up -d")


def test_a_failed_deploy_does_not_make_the_next_one_skip_elt(server: Server):
    server.deploy(server.first)
    server.answer(migrate_exit="1")
    server.deploy(server.push("elt/code.py", "2"))
    server.answer(migrate_exit="0")
    result = server.deploy(server.push("ui/page.ts", "2"))
    assert result.returncode == 0, result.stderr
    assert server.calls(" up -d")[0].endswith("api mcp ui elt")


def test_an_unhealthy_container_fails_the_deploy(server: Server):
    server.answer(health="unhealthy")
    result = server.deploy(server.first)
    assert result.returncode == 1
    assert "api is 'unhealthy'" in result.stderr


def test_re_running_an_old_job_does_not_roll_the_server_back(server: Server):
    newer = server.push("ui/page.ts", "2")
    server.deploy(newer)
    assert server.deploy(server.first).returncode == 0
    assert server.head() == newer


def test_keeps_a_local_edit_on_the_server_and_says_so(server: Server):
    sha = server.push("ui/page.ts", "2")
    server.deploy(sha)
    (server.path / "ui" / "page.ts").write_text("edited here")
    result = server.deploy(server.push("ui/page.ts", "3"))
    assert result.returncode == 1
    assert "changes of its own" in result.stderr
    assert (server.path / "ui" / "page.ts").read_text() == "edited here"
    assert not server.calls(" build ")


@pytest.mark.parametrize(
    "command", ["", "bash", "master", "$(touch hacked)", "a" * 40 + "; id"]
)
def test_the_ssh_key_can_ask_for_nothing_but_a_commit(server: Server, command: str):
    result = server.deploy(command)
    assert result.returncode == 1
    assert server.calls() == []


def test_refuses_a_commit_that_is_not_on_master(server: Server):
    sha = server.push("ui/page.ts", "2", to="other")
    result = server.deploy(sha)
    assert result.returncode == 1
    assert "not on origin/master" in result.stderr
    assert not server.calls(" build ")
