"""Pipeline: collect -> transform -> marts, with job-level retries + alerting.

Two-tier retries (plan §3): DldClient retries individual HTTP calls; this
module retries the WHOLE run via tenacity (APScheduler has no retries of its
own). Every attempt is idempotent: staging is hash-deduped and facts upsert on
natural keys, so a crashed attempt simply continues on the next one.
"""

from __future__ import annotations

import logging
import os
import signal
import threading
import time
import traceback
from datetime import date, datetime, timezone

from dxb_core.models import EtlRun
from tenacity import (
    RetryError,
    Retrying,
    retry_if_not_exception_type,
    stop_after_attempt,
    wait_exponential,
)

from dxb import alerts
from dxb.area_codes import detect_area_code_splits_safe
from dxb.collectors.client import DldClient
from dxb.collectors.dld import (
    collect_areas,
    collect_projects,
    collect_windowed,
    default_window,
)
from dxb.config import get_settings
from dxb.db.engine import get_session, source_id
from dxb.geo.buildings import enrich_missing_building_geo
from dxb.marts import rebuild_marts
from dxb.osm_geo.enrich import enrich_missing_areas
from dxb.osm_geo.projects import enrich_missing_project_geo
from dxb.transform.dld import transform_all

log = logging.getLogger(__name__)


class RunCancelled(Exception):
    """Raised when the process receives SIGTERM mid-run (e.g. `docker stop`
    on a one-off backfill container), so the run gets marked 'cancelled'
    instead of sitting at 'running' forever."""


# Process-lifetime cancellation flag, checked cooperatively at phase
# boundaries in run_pipeline() rather than relying on a raised exception to
# land in whatever thread happens to be executing. This is what closes the
# real gap that left two etl_run rows stuck at 'running' for real (2026-08-18
# and 2026-08-19): Python signal handlers can only ever be *installed* from
# the main thread, but APScheduler's BlockingScheduler always *executes* jobs
# (daily_job -> run_with_retries) on a worker thread. The previous design
# tried to install a per-call handler only `if on_main_thread`, which is
# correct as far as it goes, but means scheduled runs silently got NO
# handler at all — a SIGTERM there fell through to the OS default action
# (immediate termination, no exception, no `finally`, nothing updates the
# etl_run row). A `threading.Event` has no such restriction: it can be set
# from the main thread's signal handler and read from any worker thread, so
# install_sigterm_handler() only needs to run ONCE, from whichever entrypoint
# owns the actual main thread (scheduler.py's main(), and — for direct CLI
# invocation, which *is* the main thread — the first run_with_retries() call
# below), and every subsequent run, on any thread, sees the same flag.
_cancel_requested = threading.Event()
# Tracks whether a run is currently in flight, so the handler can tell a
# genuine mid-run SIGTERM (-> cooperative graceful cancel) apart from one
# that arrives while idle between scheduled fires (-> exit like the OS
# default would, since nothing needs to make it stop, and nothing else calls
# is_set() to notice while the process isn't inside a run).
_run_in_progress = threading.Event()


def _on_sigterm(signum, _frame) -> None:
    if _run_in_progress.is_set():
        log.warning(
            "received signal %s mid-run — requesting graceful cancellation", signum
        )
        _cancel_requested.set()
    else:
        # Idle: behave like the OS default action so `docker stop` on an
        # otherwise-quiescent scheduler still terminates promptly instead of
        # waiting out Compose's SIGKILL grace period for no reason.
        raise SystemExit(f"terminated by signal {signum}")


def install_sigterm_handler() -> None:
    """Install the process-wide SIGTERM handler. Idempotent and safe to call
    from every entrypoint that might be the first thing to run on the actual
    main thread (scheduler.py's main(), run_with_retries() below) — signal.
    signal() only works there, so this is a silent no-op off the main thread,
    trusting that whichever entrypoint owns the real main thread already
    called it before any run started."""
    if threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGTERM, _on_sigterm)


def _check_cancelled() -> None:
    """Call between phases in run_pipeline() so a SIGTERM noticed by
    _on_sigterm actually stops the run in bounded time, instead of only
    being checked once at the very end. Granularity is per-phase, not
    per-item — cheap to reason about, and the geo-enrichment phases this
    matters most for are now themselves bounded by DXB_GEO_HTTP_TIMEOUT_
    SECONDS (config.py) rather than able to run for hours on a stalled host."""
    if _cancel_requested.is_set():
        raise RunCancelled("SIGTERM received")


def run_pipeline(
    kind: str = "daily",
    date_from: date | None = None,
    date_to: date | None = None,
    with_projects: bool = True,
) -> dict:
    """One full pipeline attempt. Windows default to [watermark - 2d, today]."""
    settings = get_settings()
    started = time.monotonic()
    report: dict = {"kind": kind, "collect": {}, "transform": {}, "marts": {}}

    with get_session() as session:
        sid = source_id(session)
        with DldClient(
            page_size=settings.page_size,
            throttle_seconds=settings.throttle_seconds,
            max_concurrency=settings.max_concurrency,
        ) as client:
            report["collect"]["areas"] = collect_areas(session, client, sid)
            if with_projects:
                report["collect"]["projects"] = collect_projects(session, client, sid)
            for endpoint in ("transactions", "rents"):
                d_from, d_to = (
                    (date_from, date_to)
                    if date_from and date_to
                    else default_window(session, sid, endpoint)
                )
                report["collect"][endpoint] = collect_windowed(
                    session, client, sid, endpoint, d_from, d_to
                )
        _check_cancelled()
        report["transform"] = transform_all(session, settings.source_url)
        # Non-fatal, like the geo hooks below: finds candidate area-code
        # splits and refreshes area_code_evidence + project_area_actual only
        # — never touches dim_project, dim_building, or dim_area itself, so
        # it can never change what rebuild_marts aggregates. Run right before
        # the mart rebuild (build order per docs/AREA_CODE_MIGRATION_ANALYSIS.md)
        # so same-day detections are available for review before the next
        # rebuild if desired.
        report["area_code_splits"] = detect_area_code_splits_safe(session)
        report["marts"] = rebuild_marts(session)
        _check_cancelled()
        # Non-fatal: a newly-seen area name can create an un-enriched
        # dim_area stub on any run; never lets a geocoding hiccup fail or
        # retry today's actual data collection.
        report["geo_enrich"] = enrich_missing_areas(session)
        _check_cancelled()
        # Precise tier: Makani-geocode newly-seen buildings, then roll their
        # points up into project locations (geometric median). Incremental —
        # only new buildings, a few throttled calls per run.
        report["building_geo"] = enrich_missing_building_geo(session)
        _check_cancelled()
        # Coarse fallback last: fills the area centroid only for projects that
        # buildings did not already place (backfill_area_centroids fills NULL
        # locations only, so it never downgrades a building-derived point).
        report["project_geo"] = enrich_missing_project_geo(session)

    report["duration_seconds"] = round(time.monotonic() - started, 1)
    return report


def run_with_retries(
    kind: str = "daily",
    date_from: date | None = None,
    date_to: date | None = None,
) -> dict | None:
    """Job tier: tenacity around the whole run; one etl_run row + one alert
    per invocation, whatever the outcome."""
    settings = get_settings()

    with get_session() as session:
        run = EtlRun(
            kind=kind,
            started_at=datetime.now(timezone.utc),
            status="running",
            attempts=0,
        )
        session.add(run)
        session.commit()
        run_id = run.id

    # Idempotent no-op unless this call is itself on the main thread (true
    # for direct CLI invocation — scheduler.py's main() is the one that
    # installs it for scheduled runs, from the actual main thread, before any
    # job fires on a worker thread). Clearing _cancel_requested here matters
    # because this same long-lived process calls run_with_retries again for
    # every future scheduled fire — without clearing, a SIGTERM handled by
    # one run would silently cancel every run after it.
    install_sigterm_handler()
    _cancel_requested.clear()
    _run_in_progress.set()

    attempts = 0
    try:
        try:
            for attempt in Retrying(
                stop=stop_after_attempt(settings.job_attempts),
                wait=wait_exponential(
                    multiplier=1,
                    min=settings.job_wait_min_seconds,
                    max=settings.job_wait_max_seconds,
                ),
                retry=retry_if_not_exception_type((RunCancelled, KeyboardInterrupt)),
                reraise=False,
            ):
                with attempt:
                    attempts = attempt.retry_state.attempt_number
                    log.info(
                        "pipeline %s attempt %s/%s",
                        kind,
                        attempts,
                        settings.job_attempts,
                    )
                    report = run_pipeline(kind, date_from, date_to)
        except RetryError as retry_err:
            error_text = "".join(
                traceback.format_exception(retry_err.last_attempt.exception())
            )
            log.error("pipeline failed after %s attempts:\n%s", attempts, error_text)
            with get_session() as session:
                run = session.get(EtlRun, run_id)
                run.status = "failed"
                run.attempts = attempts
                run.finished_at = datetime.now(timezone.utc)
                run.error = error_text[-8000:]
                session.commit()
            alerts.notify_failure(error_text[-8000:], attempts, settings)
            return None
        except (RunCancelled, KeyboardInterrupt) as cancel_err:
            log.warning(
                "pipeline %s cancelled on attempt %s: %s", kind, attempts, cancel_err
            )
            with get_session() as session:
                run = session.get(EtlRun, run_id)
                run.status = "cancelled"
                run.attempts = attempts
                run.finished_at = datetime.now(timezone.utc)
                run.error = f"cancelled: {cancel_err}"
                session.commit()
            return None
    finally:
        _run_in_progress.clear()
        if _cancel_requested.is_set():
            # A mid-run SIGTERM means "stop the container", not "skip
            # today's run and keep waiting for tomorrow's cron fire" — the
            # etl_run row is now safely marked (whichever status this
            # attempt actually reached), so terminate the process instead of
            # looping back into BlockingScheduler's idle wait, where
            # `docker stop` would otherwise sit out the full grace period
            # before Compose's own SIGKILL finally ends it.
            #
            # Raising SystemExit directly here would NOT do this reliably:
            # Python only exits the interpreter on an uncaught SystemExit
            # reaching the MAIN thread. For a scheduled run this function is
            # executing on an APScheduler worker thread, where an escaping
            # exception is just logged and swallowed (see scheduler.py's own
            # "a crashed job never kills the scheduler process" comment) —
            # exactly the behavior we want for an accidental crash, but wrong
            # for a deliberate stop. Re-delivering SIGTERM to our own process
            # instead always reaches the main thread; _run_in_progress is
            # already clear by this point, so _on_sigterm takes its "idle"
            # branch and raises SystemExit there, which does terminate the
            # process (for direct CLI invocation this run_with_retries call
            # already IS on the main thread, so the same re-signal still
            # works correctly there too).
            os.kill(os.getpid(), signal.SIGTERM)

    with get_session() as session:
        run = session.get(EtlRun, run_id)
        run.status = "ok"
        run.attempts = attempts
        run.finished_at = datetime.now(timezone.utc)
        run.report = report
        session.commit()
    alerts.notify_success(report, attempts, settings)
    return report
