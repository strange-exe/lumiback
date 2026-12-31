"""A parallel run (`pytest -n`) gives each worker a database of its own beside TEST_DATABASE_URL
(conftest.worker_db_url): every worker drops and rebuilds its schema and truncates its tables
after each test, so two workers on one database would erase each other's rows."""

from sqlalchemy import make_url

from app.config import TestDbSettings
from tests import conftest

BASE = "postgresql+psycopg://outing_test:p%40ss@localhost:5432/outing_test"


def test_a_run_without_workers_uses_the_url_as_it_is():
    assert conftest.worker_db_url(BASE, "master") == BASE


def test_each_worker_gets_its_own_database_on_the_same_server():
    first, second = (make_url(conftest.worker_db_url(BASE, w)) for w in ("gw0", "gw1"))
    assert (first.database, second.database) == ("outing_gw0_test", "outing_gw1_test")
    base = make_url(BASE)
    for url in (first, second):
        assert url.set(database=base.database) == base  # same driver, role, password, host, port


def test_a_workers_database_still_passes_the_local_test_only_check():
    url = conftest.worker_db_url(BASE, "gw3")
    settings = TestDbSettings(_env_file=None, test_database_url=url)  # type: ignore[call-arg]
    assert settings.test_database_url.get_secret_value() == url
