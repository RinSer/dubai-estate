"""`GeoRepository`'s properties-merge logic — the honesty-critical part.

Mirrors `test_buildings_and_compare.py`'s `_Repo` pattern: subclass the real
repository and stub out only the piece that would otherwise need a real
database (here, the mart-reading helpers `_latest_project_metrics` /
`_building_metrics`, plus a fake session for the plain dimension-row select),
so the merge behaviour actually under test — which properties land on which
feature, and which never do — runs against the real `projects_geojson` /
`buildings_geojson` code, not a re-implementation of it.
"""

from __future__ import annotations

from types import SimpleNamespace

from dxb_api.repositories.geo import GeoRepository


class _Settings:
    default_min_sample = 20
    max_entity_ids = 200


class _FakeResult:
    def __init__(self, rows):
        self._rows = rows

    def all(self):
        return self._rows


class _FakeSession:
    """Only ever asked for the plain dimension-row select in these tests —
    `_latest_project_metrics` / `_building_metrics` are stubbed below instead
    of exercised through SQL, same reasoning as `_Repo` in
    test_buildings_and_compare.py."""

    def __init__(self, rows):
        self._rows = rows

    async def execute(self, stmt):
        return _FakeResult(self._rows)


class _StubGeoRepo(GeoRepository):
    def __init__(self, rows, *, project_metrics=None, building_metrics=None):
        self._session = _FakeSession(rows)
        self._settings = _Settings()
        self._stub_project_metrics = project_metrics or {}
        self._stub_building_metrics = building_metrics or {}

    async def _latest_project_metrics(self, usage, month_from, month_to, min_sample):
        return self._stub_project_metrics

    async def _building_metrics(self, usage, min_sample):
        return self._stub_building_metrics


def _project_row(id=1, geo_match_method="building_point"):
    return SimpleNamespace(
        id=id,
        name_en="MARINA TOWER",
        area_id=5,
        status="Ready",
        geo_match_method=geo_match_method,
        geo_building_count=2,
        geo_spread_m=15.0,
        geometry='{"type":"Point","coordinates":[55.1,25.1]}',
    )


def _building_row(id=1):
    return SimpleNamespace(
        id=id,
        name_en="LAKE TERRACE",
        area_id=5,
        project_id=9,
        floors=14,
        rooms="3 B/R",
        geometry='{"type":"Point","coordinates":[55.1,25.1]}',
    )


# ------------------------------------------------------------- projects


async def test_project_feature_carries_metric_keys_when_a_mart_row_exists():
    metrics = {
        1: {
            "metric_month": "2026-06-01",
            "usage": "Residential",
            "sale_median_price_m2": 12000.0,
            "sale_cnt": 30,
            "rent_median_annual_m2": 900.0,
            "rent_cnt": 5,
            "gross_yield_pct": 7.5,
        }
    }
    repo = _StubGeoRepo([_project_row()], project_metrics=metrics)
    result = await repo.projects_geojson()
    props = result["features"][0]["properties"]
    assert props["metric_month"] == "2026-06-01"
    assert props["sale_median_price_m2"] == 12000.0
    assert props["sale_cnt"] == 30
    assert props["rent_median_annual_m2"] == 900.0
    assert props["rent_cnt"] == 5
    assert props["gross_yield_pct"] == 7.5


async def test_project_without_a_qualifying_mart_row_has_no_metric_keys():
    """No row survived `_latest_project_metrics`'s filters for this project
    (e.g. below min_sample) — the metric keys must be group-absent, the same
    documented behaviour as an area with no qualifying month, not present
    with null values."""
    repo = _StubGeoRepo([_project_row()], project_metrics={})
    result = await repo.projects_geojson()
    props = result["features"][0]["properties"]
    for key in (
        "metric_month",
        "usage",
        "sale_median_price_m2",
        "sale_cnt",
        "rent_median_annual_m2",
        "rent_cnt",
        "gross_yield_pct",
    ):
        assert key not in props
    # The non-metric geo properties are still there regardless.
    assert props["project_id"] == 1
    assert props["is_precise"] is True


async def test_project_geo_fields_are_untouched_by_the_metrics_merge():
    repo = _StubGeoRepo([_project_row(geo_match_method="area_centroid")])
    result = await repo.projects_geojson()
    props = result["features"][0]["properties"]
    assert props["geo_match_method"] == "area_centroid"
    assert props["is_precise"] is False
    assert props["geo_building_count"] == 2
    assert props["geo_spread_m"] == 15.0


# ------------------------------------------------------------- buildings


async def test_building_feature_never_carries_rent_or_yield_keys():
    metrics = {
        1: {
            "usage": "Residential",
            "sale_median_price_m2": 15000.0,
            "sale_cnt": 12,
            "sample_tier": "strong",
        }
    }
    repo = _StubGeoRepo([_building_row()], building_metrics=metrics)
    result = await repo.buildings_geojson()
    props = result["features"][0]["properties"]
    assert "rent_median_annual_m2" not in props
    assert "rent_cnt" not in props
    assert "gross_yield_pct" not in props
    assert props["sale_median_price_m2"] == 15000.0
    assert props["sale_cnt"] == 12
    assert props["sample_tier"] == "strong"


async def test_building_without_a_qualifying_mart_row_has_no_metric_keys():
    repo = _StubGeoRepo([_building_row()], building_metrics={})
    result = await repo.buildings_geojson()
    props = result["features"][0]["properties"]
    for key in (
        "usage",
        "sale_median_price_m2",
        "sale_cnt",
        "sample_tier",
        "rent_median_annual_m2",
        "rent_cnt",
        "gross_yield_pct",
    ):
        assert key not in props
    assert props["building_id"] == 1
    assert props["is_precise"] is True
