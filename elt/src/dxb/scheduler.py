"""APScheduler entrypoint: fires the retry-wrapped daily pipeline.

Retries/alerts live in pipeline.run_with_retries (APScheduler itself has
neither); a crashed job never kills the scheduler process.
"""

from __future__ import annotations

import logging

from apscheduler.schedulers.blocking import BlockingScheduler
from apscheduler.triggers.cron import CronTrigger

from dxb.config import get_settings
from dxb.pipeline import install_sigterm_handler, run_with_retries

log = logging.getLogger(__name__)


def daily_job() -> None:
    run_with_retries(kind="daily")


def build_scheduler() -> BlockingScheduler:
    settings = get_settings()
    scheduler = BlockingScheduler()
    scheduler.add_job(
        daily_job,
        CronTrigger(hour=settings.schedule_hour, minute=settings.schedule_minute),
        id="daily_pipeline",
        max_instances=1,
        coalesce=True,  # missed runs (host asleep) collapse into one
        misfire_grace_time=3600,
    )
    return scheduler


def main() -> None:
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s"
    )
    settings = get_settings()
    # Must happen here, on the actual main thread, before scheduler.start().
    # BlockingScheduler executes jobs (daily_job) on its own worker thread,
    # where signal.signal() would raise — installing from run_with_retries()
    # alone would silently skip it for every scheduled run (this is exactly
    # what left two etl_run rows stuck at 'running' for real on 2026-08-18
    # and 2026-08-19: a SIGTERM mid-run had no handler at all and fell
    # through to the OS default, killing the process with no bookkeeping).
    install_sigterm_handler()
    scheduler = build_scheduler()
    log.info(
        "scheduler started; daily pipeline at %02d:%02d (%s)",
        settings.schedule_hour,
        settings.schedule_minute,
        "container TZ",
    )
    scheduler.start()
