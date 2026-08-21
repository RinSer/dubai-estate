"""Unit tests for dxb.pipeline.run_with_retries (job/retry tier).

run_pipeline itself is patched out; get_session is replaced by an in-memory
fake, and tenacity waits are zeroed via env so tests are instant.
"""

from __future__ import annotations

import os
import signal
import threading

import pytest

from dxb import pipeline


@pytest.fixture(autouse=True)
def instant_retries(monkeypatch):
    monkeypatch.setenv("DXB_JOB_WAIT_MIN_SECONDS", "0")
    monkeypatch.setenv("DXB_JOB_WAIT_MAX_SECONDS", "0")


@pytest.fixture(autouse=True)
def _reset_signal_state():
    """install_sigterm_handler() is process-wide and deliberately never
    restores a previous handler (see its docstring — it's meant to persist
    for the process's lifetime, not be swapped per call). That's correct for
    the real process but would leak the pytest process's own SIGTERM handler
    across tests/files without this: snapshot and restore it, and reset the
    two module-level Events so no test's cancellation state bleeds into the
    next."""
    original_handler = signal.getsignal(signal.SIGTERM)
    pipeline._cancel_requested.clear()
    pipeline._run_in_progress.clear()
    yield
    signal.signal(signal.SIGTERM, original_handler)
    pipeline._cancel_requested.clear()
    pipeline._run_in_progress.clear()


def test_succeeds_after_two_failures(monkeypatch, mocker, fake_session_store):
    monkeypatch.setenv("DXB_JOB_ATTEMPTS", "3")
    mocker.patch("dxb.pipeline.get_session", fake_session_store)
    report = {"kind": "daily", "ok": True}
    run_pipeline = mocker.patch(
        "dxb.pipeline.run_pipeline",
        side_effect=[RuntimeError("net down"), RuntimeError("net down"), report],
    )
    notify_success = mocker.patch("dxb.pipeline.alerts.notify_success")
    notify_failure = mocker.patch("dxb.pipeline.alerts.notify_failure")

    result = pipeline.run_with_retries("daily")

    assert result == report
    assert run_pipeline.call_count == 3
    notify_failure.assert_not_called()
    notify_success.assert_called_once()
    assert notify_success.call_args[0][0] == report  # report
    assert notify_success.call_args[0][1] == 3  # attempts

    run = fake_session_store.store[1]
    assert run.status == "ok"
    assert run.attempts == 3
    assert run.report == report
    assert run.finished_at is not None


def test_fails_after_exhausting_attempts(monkeypatch, mocker, fake_session_store):
    monkeypatch.setenv("DXB_JOB_ATTEMPTS", "2")
    mocker.patch("dxb.pipeline.get_session", fake_session_store)
    run_pipeline = mocker.patch(
        "dxb.pipeline.run_pipeline", side_effect=RuntimeError("boom")
    )
    notify_success = mocker.patch("dxb.pipeline.alerts.notify_success")
    notify_failure = mocker.patch("dxb.pipeline.alerts.notify_failure")

    result = pipeline.run_with_retries("daily")

    assert result is None
    assert run_pipeline.call_count == 2
    notify_success.assert_not_called()
    notify_failure.assert_called_once()
    error_text, attempts = (
        notify_failure.call_args[0][0],
        notify_failure.call_args[0][1],
    )
    assert attempts == 2
    assert "boom" in error_text

    run = fake_session_store.store[1]
    assert run.status == "failed"
    assert run.attempts == 2
    assert "boom" in run.error
    assert run.finished_at is not None


def test_single_attempt_success(monkeypatch, mocker, fake_session_store):
    monkeypatch.setenv("DXB_JOB_ATTEMPTS", "3")
    mocker.patch("dxb.pipeline.get_session", fake_session_store)
    report = {"ok": 1}
    run_pipeline = mocker.patch("dxb.pipeline.run_pipeline", return_value=report)
    notify_success = mocker.patch("dxb.pipeline.alerts.notify_success")
    mocker.patch("dxb.pipeline.alerts.notify_failure")

    result = pipeline.run_with_retries("daily")

    assert result == report
    assert run_pipeline.call_count == 1
    assert notify_success.call_args[0][1] == 1  # attempts=1
    assert fake_session_store.store[1].status == "ok"


# --------------------------------------------------------- cancellation


def test_run_cancelled_marks_status_cancelled_not_failed(
    monkeypatch, mocker, fake_session_store
):
    """RunCancelled (raised by the SIGTERM handler mid-run) must not be
    treated as an ordinary failure: no retry, no failure alert, status
    'cancelled' rather than 'failed'."""
    monkeypatch.setenv("DXB_JOB_ATTEMPTS", "3")
    mocker.patch("dxb.pipeline.get_session", fake_session_store)
    run_pipeline = mocker.patch(
        "dxb.pipeline.run_pipeline",
        side_effect=pipeline.RunCancelled("received signal 15"),
    )
    notify_success = mocker.patch("dxb.pipeline.alerts.notify_success")
    notify_failure = mocker.patch("dxb.pipeline.alerts.notify_failure")

    result = pipeline.run_with_retries("backfill")

    assert result is None
    assert run_pipeline.call_count == 1  # not retried
    notify_success.assert_not_called()
    notify_failure.assert_not_called()

    run = fake_session_store.store[1]
    assert run.status == "cancelled"
    assert run.attempts == 1
    assert "received signal 15" in run.error
    assert run.finished_at is not None


def test_keyboard_interrupt_also_marks_cancelled(
    monkeypatch, mocker, fake_session_store
):
    monkeypatch.setenv("DXB_JOB_ATTEMPTS", "3")
    mocker.patch("dxb.pipeline.get_session", fake_session_store)
    run_pipeline = mocker.patch(
        "dxb.pipeline.run_pipeline", side_effect=KeyboardInterrupt
    )

    result = pipeline.run_with_retries("backfill")

    assert result is None
    assert run_pipeline.call_count == 1
    assert fake_session_store.store[1].status == "cancelled"


def test_signal_handler_skipped_off_main_thread(
    monkeypatch, mocker, fake_session_store
):
    """APScheduler runs daily jobs in a worker thread, where Python forbids
    installing a signal handler (ValueError: signal only works in main
    thread). run_with_retries must detect this and skip installation rather
    than crash."""
    monkeypatch.setenv("DXB_JOB_ATTEMPTS", "1")
    mocker.patch("dxb.pipeline.get_session", fake_session_store)
    mocker.patch("dxb.pipeline.run_pipeline", return_value={"ok": 1})
    mocker.patch("dxb.pipeline.alerts.notify_success")

    outcome = {}

    def worker():
        try:
            outcome["result"] = pipeline.run_with_retries("daily")
        except Exception as e:  # pragma: no cover - failure path only
            outcome["error"] = e

    t = threading.Thread(target=worker)
    t.start()
    t.join(timeout=5)

    assert "error" not in outcome
    assert outcome["result"] == {"ok": 1}


# ------------------------------------------ cooperative cancellation flag


def test_check_cancelled_raises_only_when_flag_set():
    pipeline._check_cancelled()  # flag clear: no-op

    pipeline._cancel_requested.set()
    with pytest.raises(pipeline.RunCancelled):
        pipeline._check_cancelled()


def test_on_sigterm_sets_flag_when_run_in_progress():
    """The real fix for the 2026-08-18/08-19 stuck rows: mid-run, SIGTERM
    must request cooperative cancellation rather than fall through to the OS
    default (which killed the process with no bookkeeping at all)."""
    pipeline._run_in_progress.set()

    pipeline._on_sigterm(signal.SIGTERM, None)  # must not raise

    assert pipeline._cancel_requested.is_set()


def test_on_sigterm_exits_when_idle():
    """Between scheduled fires nothing is checking the flag, so an idle
    process must still terminate promptly on SIGTERM (matching the OS
    default) instead of ignoring it until Compose's SIGKILL grace period."""
    assert not pipeline._run_in_progress.is_set()

    with pytest.raises(SystemExit):
        pipeline._on_sigterm(signal.SIGTERM, None)

    assert not pipeline._cancel_requested.is_set()


def test_install_sigterm_handler_off_main_thread_is_noop():
    """signal.signal() raises ValueError off the main thread; this is what
    a scheduled run (executing in an APScheduler worker thread) needs to
    tolerate silently — scheduler.py's main() is responsible for installing
    it from the real main thread instead."""
    errors = []

    def worker():
        try:
            pipeline.install_sigterm_handler()
        except Exception as e:  # pragma: no cover - failure path only
            errors.append(e)

    t = threading.Thread(target=worker)
    t.start()
    t.join(timeout=5)

    assert errors == []


def test_run_with_retries_clears_stale_cancel_flag(mocker, fake_session_store):
    """A SIGTERM handled by an earlier run must not silently cancel every
    run after it in the same long-lived scheduler process — the flag has to
    be cleared at the start of each new run_with_retries() call."""
    pipeline._cancel_requested.set()  # simulate leftover from a prior cancelled run
    mocker.patch("dxb.pipeline.get_session", fake_session_store)
    mocker.patch("dxb.pipeline.run_pipeline", return_value={"ok": 1})
    mocker.patch("dxb.pipeline.alerts.notify_success")

    result = pipeline.run_with_retries("daily")

    assert result == {"ok": 1}
    assert fake_session_store.store[1].status == "ok"


def test_cancelled_run_re_signals_process_to_actually_terminate(
    mocker, fake_session_store
):
    """A mid-run SIGTERM must not just cancel the current run and leave the
    scheduler looping — it has to actually end the process, or `docker stop`
    sits out the full grace period waiting for a SIGKILL every time it
    catches a run in flight."""
    monkeypatch_kill = mocker.patch("dxb.pipeline.os.kill")
    mocker.patch("dxb.pipeline.get_session", fake_session_store)

    def fake_run_pipeline(*args, **kwargs):
        pipeline._cancel_requested.set()  # simulate the SIGTERM handler firing
        raise pipeline.RunCancelled("received signal 15")

    mocker.patch("dxb.pipeline.run_pipeline", side_effect=fake_run_pipeline)

    result = pipeline.run_with_retries("daily")

    assert result is None
    assert fake_session_store.store[1].status == "cancelled"
    monkeypatch_kill.assert_called_once_with(os.getpid(), signal.SIGTERM)


def test_ordinary_completion_does_not_re_signal(mocker, fake_session_store):
    """The re-signal-to-terminate path must only fire when a SIGTERM was
    actually involved — an ordinary successful run must not kill the
    process."""
    kill = mocker.patch("dxb.pipeline.os.kill")
    mocker.patch("dxb.pipeline.get_session", fake_session_store)
    mocker.patch("dxb.pipeline.run_pipeline", return_value={"ok": 1})
    mocker.patch("dxb.pipeline.alerts.notify_success")

    result = pipeline.run_with_retries("daily")

    assert result == {"ok": 1}
    kill.assert_not_called()


def test_run_in_progress_set_during_run_and_cleared_after(mocker, fake_session_store):
    mocker.patch("dxb.pipeline.get_session", fake_session_store)
    seen_in_progress = {}

    def fake_run_pipeline(*args, **kwargs):
        seen_in_progress["during"] = pipeline._run_in_progress.is_set()
        return {"ok": 1}

    mocker.patch("dxb.pipeline.run_pipeline", side_effect=fake_run_pipeline)
    mocker.patch("dxb.pipeline.alerts.notify_success")

    pipeline.run_with_retries("daily")

    assert seen_in_progress["during"] is True
    assert not pipeline._run_in_progress.is_set()
