"""APScheduler entrypoint: fires the retry-wrapped daily pipeline, plus one
extra run late on 31 December.

Retries/alerts live in pipeline.run_with_retries (APScheduler itself has
neither); a crashed job never kills the scheduler process.
"""

from __future__ import annotations

import logging
import threading
from zoneinfo import ZoneInfo

from apscheduler.schedulers.blocking import BlockingScheduler
from apscheduler.triggers.cron import CronTrigger

from dxb.config import get_settings
from dxb.pipeline import install_sigterm_handler, run_with_retries

log = logging.getLogger(__name__)

DUBAI = ZoneInfo("Asia/Dubai")

# APScheduler's max_instances only stops a job from overlapping ITSELF. A
# year-end run that needs its retries could still be going at 02:30, and
# run_with_retries keeps its cancellation state in process-wide flags, so two
# runs at once would clear each other's. The later one waits instead.
_one_run_at_a_time = threading.Lock()


def daily_job() -> None:
    with _one_run_at_a_time:
        run_with_retries(kind="daily")


def year_end_job() -> None:
    """The gateway only serves the current calendar year, so whatever was
    registered on 31 December is gone by the daily run of 1 January. This is
    the ordinary pipeline with its ordinary window ([watermark - 2d, today]),
    just run while the day can still be collected."""
    with _one_run_at_a_time:
        run_with_retries(kind="year_end")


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
    scheduler.add_job(
        year_end_job,
        # Dubai time whatever the container's TZ is: the deadline is midnight
        # there, and being hours off would lose the day without an error.
        CronTrigger.from_crontab(settings.year_end_cron, timezone=DUBAI),
        id="year_end_pipeline",
        max_instances=1,
        coalesce=True,
        # Still worth trying after midnight; the daily run is at 02:30.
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
        "scheduler started; daily pipeline at %02d:%02d (%s); "
        "year-end pipeline at cron '%s' (Asia/Dubai)",
        settings.schedule_hour,
        settings.schedule_minute,
        "container TZ",
        settings.year_end_cron,
    )
    scheduler.start()
