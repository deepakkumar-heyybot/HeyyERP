"""Pure safety and allocation tests for the append-only manual demo seed."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from seed_manual_demo import (  # noqa: E402
    MODULE_TARGETS,
    select_units,
    validate_target,
)


def test_module_targets_are_exactly_one_thousand_business_rows():
    assert sum(MODULE_TARGETS.values()) == 1000
    assert len(MODULE_TARGETS) == 12
    assert all(count > 0 for count in MODULE_TARGETS.values())


def test_select_units_chooses_three_busiest_existing_units_only():
    ranked = [
        ("u1", "S95BCB899C", 18),
        ("u2", "S9FACE271E", 14),
        ("u3", "S6A111E30F", 9),
        ("u4", "S0A09DA018", 6),
    ]
    assert select_units(ranked) == ["u1", "u2", "u3"]


def test_target_requires_explicit_test_data_confirmation():
    with pytest.raises(ValueError, match="confirm-test-data"):
        validate_target(
            {"APP_ENV": "development"},
            {"DATABASE_URL": "postgresql://owner@db.proxy.rlwy.net/railway"},
            expected_host="db.proxy.rlwy.net",
            confirm_test_data=False,
        )


def test_target_refuses_production_and_unexpected_railway_host():
    api = {
        "APP_ENV": "production",
        "DATABASE_URL": "postgresql://app@db.proxy.rlwy.net/railway",
        "ORG_TENANT_MAP": '{"v-rub-suspensions":"tenant-1"}',
        "REQUIRED_ORG_SLUG": "v-rub-suspensions",
    }
    owner = {"MIGRATION_DATABASE_URL": "postgresql://owner@db.proxy.rlwy.net/railway"}
    with pytest.raises(ValueError, match="production"):
        validate_target(api, owner, expected_host="db.proxy.rlwy.net", confirm_test_data=True)
    api["APP_ENV"] = "development"
    with pytest.raises(ValueError, match="host"):
        validate_target(api, owner, expected_host="other.proxy.rlwy.net", confirm_test_data=True)


def test_target_requires_matching_database_tenant_and_org_mapping():
    api = {
        "APP_ENV": "development",
        "DATABASE_URL": "postgresql://app@db.proxy.rlwy.net/railway",
        "ORG_TENANT_MAP": '{"v-rub-suspensions":"tenant-1"}',
        "REQUIRED_ORG_SLUG": "v-rub-suspensions",
    }
    owner = {"MIGRATION_DATABASE_URL": "postgresql://owner@db.proxy.rlwy.net/railway"}
    target = validate_target(api, owner, expected_host="db.proxy.rlwy.net", confirm_test_data=True)
    assert target.tenant_id == "tenant-1"
    owner["MIGRATION_DATABASE_URL"] = "postgresql://owner@db.proxy.rlwy.net/other"
    with pytest.raises(ValueError, match="database"):
        validate_target(api, owner, expected_host="db.proxy.rlwy.net", confirm_test_data=True)
