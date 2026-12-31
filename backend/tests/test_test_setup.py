"""The test suite's own setup (tests/conftest.py): per-worker databases and the cheap hasher."""

import argon2
import pytest

from app.config import TestDbSettings
from app.security import passwords
from tests.conftest import CHEAP_HASHER, worker_db_url

BASE = "postgresql+psycopg://u:p@localhost:5432/outing_test"


def test_each_worker_gets_its_own_local_test_database():
    assert worker_db_url(BASE, "gw0") == "postgresql+psycopg://u:p@localhost:5432/outing_gw0_test"
    assert worker_db_url(BASE, "gw12").endswith("/outing_gw12_test")


def test_a_worker_database_still_passes_the_safety_checks():
    url = worker_db_url(BASE, "gw3")
    checked = TestDbSettings(_env_file=None, test_database_url=url)  # type: ignore[call-arg]
    assert checked.test_database_url.get_secret_value() == url


@pytest.mark.parametrize("worker", ["master", "gw0; DROP DATABASE x", "gw", "../gw0", "GW0"])
def test_only_xdist_worker_ids_name_a_database(worker):
    with pytest.raises(ValueError):
        worker_db_url(BASE, worker)


def test_ordinary_tests_hash_with_the_cheap_parameters():
    assert passwords._hasher is CHEAP_HASHER
    params = argon2.extract_parameters(passwords._hasher.hash("harbour-lantern-quietly-71"))
    assert params.type == argon2.Type.ID  # still real Argon2id, only cheaper
