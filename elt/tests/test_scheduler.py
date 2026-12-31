"""Unit tests for dxb.scheduler (job registration + cron wiring)."""

from __future__ import annotations

import threading
from datetime import datetime

from dxb import scheduler


def _cron_field(trigger, name: str) -> str:
    for field in trigger.fields:
        if field.name == name:
            return str(field)
    raise AssertionError(f"no cron field {name!r}")


def test_build_scheduler_registers_daily_job(monkeypatch):
    monkeypatch.setenv("DXB_SCHEDULE_HOUR", "7")
    monkeypatch.setenv("DXB_SCHEDULE_MINUTE", "15")

    sched = scheduler.build_scheduler()
    job = sched.get_job("daily_pipeline")

    assert job is not None
    assert job.id == "daily_pipeline"
    assert _cron_field(job.trigger, "hour") == "7"
    assert _cron_field(job.trigger, "minute") == "15"


def test_build_scheduler_uses_default_schedule(monkeypatch):
    monkeypatch.delenv("DXB_SCHEDULE_HOUR", raising=False)
    monkeypatch.delenv("DXB_SCHEDULE_MINUTE", raising=False)

    sched = scheduler.build_scheduler()
    job = sched.get_job("daily_pipeline")

    assert _cron_field(job.trigger, "hour") == "2"
    assert _cron_field(job.trigger, "minute") == "30"


def test_build_scheduler_job_func_is_daily_job(monkeypatch):
    sched = scheduler.build_scheduler()
    job = sched.get_job("daily_pipeline")
    assert job.func is scheduler.daily_job


def test_daily_job_calls_run_with_retries(mocker):
    run = mocker.patch("dxb.scheduler.run_with_retries")
    scheduler.daily_job()
    run.assert_called_once_with(kind="daily")


def _year_end_fires_after(moment: datetime) -> datetime:
    job = scheduler.build_scheduler().get_job("year_end_pipeline")
    assert job.func is scheduler.year_end_job
    return job.trigger.get_next_fire_time(None, moment)


def test_year_end_job_fires_every_31_december_at_2330_dubai_time():
    dubai = scheduler.DUBAI
    first = _year_end_fires_after(datetime(2026, 3, 1, tzinfo=dubai))
    assert first.isoformat() == "2026-12-31T23:30:00+04:00"
    following = _year_end_fires_after(datetime(2027, 1, 1, tzinfo=dubai))
    assert following.isoformat() == "2027-12-31T23:30:00+04:00"


def test_year_end_time_can_be_overridden_and_stays_dubai_time(monkeypatch):
    monkeypatch.setenv("DXB_YEAR_END_CRON", "5 18 31 12 *")
    fires = _year_end_fires_after(datetime(2026, 12, 31, tzinfo=scheduler.DUBAI))
    assert fires.isoformat() == "2026-12-31T18:05:00+04:00"


def test_year_end_job_runs_the_normal_pipeline_over_the_default_window(mocker):
    run = mocker.patch("dxb.scheduler.run_with_retries")
    scheduler.year_end_job()
    run.assert_called_once_with(kind="year_end")


def test_daily_run_waits_for_a_year_end_run_that_is_still_going(mocker):
    order: list[str] = []
    year_end_started, let_it_finish = threading.Event(), threading.Event()

    def fake_run(kind: str) -> None:
        order.append(f"{kind} start")
        if kind == "year_end":
            year_end_started.set()
            assert let_it_finish.wait(5)
        order.append(f"{kind} end")

    mocker.patch("dxb.scheduler.run_with_retries", side_effect=fake_run)
    year_end = threading.Thread(target=scheduler.year_end_job)
    year_end.start()
    assert year_end_started.wait(5)
    daily = threading.Thread(target=scheduler.daily_job)
    daily.start()
    daily.join(0.2)
    assert daily.is_alive() and order == ["year_end start"]
    let_it_finish.set()
    year_end.join(5)
    daily.join(5)

    assert order == ["year_end start", "year_end end", "daily start", "daily end"]


def test_a_crashed_run_does_not_block_the_next_one(mocker):
    run = mocker.patch(
        "dxb.scheduler.run_with_retries", side_effect=[RuntimeError("boom"), None]
    )
    try:
        scheduler.year_end_job()
    except RuntimeError:
        pass
    scheduler.daily_job()
    assert run.call_count == 2


def test_main_installs_sigterm_handler_before_starting_scheduler(mocker):
    """Must happen here, before scheduler.start(), on the real main thread —
    BlockingScheduler executes jobs on a worker thread, where installing a
    handler would raise. Calling it only from run_with_retries() would
    silently skip it for every scheduled run, which is exactly what left two
    etl_run rows stuck at 'running' on 2026-08-18 and 2026-08-19."""
    manager = mocker.MagicMock()
    install = mocker.patch("dxb.scheduler.install_sigterm_handler")
    build = mocker.patch("dxb.scheduler.build_scheduler")
    manager.attach_mock(install, "install")
    manager.attach_mock(build, "build")
    manager.attach_mock(build.return_value.start, "start")

    scheduler.main()

    assert [c[0] for c in manager.mock_calls] == ["install", "build", "start"]
