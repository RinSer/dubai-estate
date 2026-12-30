"""Settings for the read-only API.

Same plain-dataclass style as the ELT's config (no pydantic-settings) so both
services read env the same way. Everything is resolved once at startup.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache


def _get(name: str, default: str) -> str:
    # .strip() mirrors the ELT's loader: some .env consumers keep trailing
    # whitespace that Docker Compose's parser would have trimmed.
    v = os.environ.get(name, "").strip()
    return v if v != "" else default


@dataclass(frozen=True)
class Settings:
    # --- database (read replica ready: only the host changes) ---
    db_host: str
    db_port: int
    db_user: str
    db_password: str
    db_name: str
    db_pool_size: int
    db_max_overflow: int
    db_statement_timeout_ms: int

    # --- query bounds (LLM-safety, API_DESIGN.md §6) ---
    max_page_limit: int = 1000
    default_page_limit: int = 100
    # 250, not 200: the map's Selection filter mode lets a user tick entities
    # and sends the whole set as one `area_ids`/`project_ids` CSV, so this is
    # now a user-facing ceiling rather than only an LLM guard. The UI caps its
    # own selection at the same number — if these two ever diverge, the 201st
    # tick starts 422-ing with no visible cause.
    max_entity_ids: int = 250
    default_min_sample: int = 20
    trgm_threshold: float = 0.30
    # Two candidates whose similarity differs by less than this are treated as
    # ambiguous -> 422 with candidates, rather than silently picking one.
    trgm_ambiguity_margin: float = 0.05

    # Set to "/api" in compose (docker-compose.yml), empty everywhere else.
    # nginx strips the /api prefix before forwarding (nginx.conf's `rewrite`),
    # so this app only ever *receives* unprefixed paths — root_path changes
    # nothing about routing. It exists purely so FastAPI's generated URLs
    # (the docs page's embedded openapi.json fetch, the openapi spec's
    # `servers` entry) point back through the proxy instead of at the
    # container's own unprefixed root, which 404s from outside nginx. See
    # https://fastapi.tiangolo.com/advanced/behind-a-proxy/.
    root_path: str = ""

    @property
    def dsn(self) -> str:
        return (
            f"postgresql+psycopg://{self.db_user}:{self.db_password}"
            f"@{self.db_host}:{self.db_port}/{self.db_name}"
        )


def build_settings() -> Settings:
    return Settings(
        db_host=_get("DXB_DB_HOST", "localhost"),
        db_port=int(_get("DXB_DB_PORT", "5432")),
        # Defaults to the read-only role, not the ELT's read-write user
        # (API_DESIGN.md §4, layer 1).
        db_user=_get("DXB_API_DB_USER", "dxb_readonly"),
        db_password=_get("DXB_API_DB_PASSWORD", ""),
        db_name=_get("POSTGRES_DB", "dxb"),
        db_pool_size=int(_get("DXB_API_DB_POOL_SIZE", "10")),
        db_max_overflow=int(_get("DXB_API_DB_MAX_OVERFLOW", "5")),
        db_statement_timeout_ms=int(_get("DXB_API_STATEMENT_TIMEOUT_MS", "15000")),
        max_page_limit=int(_get("DXB_MAX_PAGE_LIMIT", "1000")),
        default_page_limit=int(_get("DXB_DEFAULT_PAGE_LIMIT", "100")),
        max_entity_ids=int(_get("DXB_MAX_ENTITY_IDS", "250")),
        default_min_sample=int(_get("DXB_DEFAULT_MIN_SAMPLE", "20")),
        trgm_threshold=float(_get("DXB_TRGM_THRESHOLD", "0.30")),
        trgm_ambiguity_margin=float(_get("DXB_TRGM_AMBIGUITY_MARGIN", "0.05")),
        root_path=_get("DXB_API_ROOT_PATH", ""),
    )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return build_settings()
