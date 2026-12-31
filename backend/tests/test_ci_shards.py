"""CI splits the backend suite across jobs by test file (tests/conftest.py, PYTEST_SHARD)."""

import pytest

from tests.conftest import parse_shard, shard_files

COUNTS = {"a.py": 50, "b.py": 40, "c.py": 30, "d.py": 20, "e.py": 10, "f.py": 5}


def test_every_file_lands_in_exactly_one_shard():
    shards = shard_files(COUNTS, 3)
    assert sorted(f for shard in shards for f in shard) == sorted(COUNTS)


def test_shards_get_about_the_same_number_of_tests():
    sizes = [sum(COUNTS[f] for f in shard) for shard in shard_files(COUNTS, 2)]
    assert max(sizes) - min(sizes) <= max(COUNTS.values()) // 2


def test_the_split_does_not_depend_on_collection_order():
    backwards = dict(reversed(list(COUNTS.items())))
    assert shard_files(COUNTS, 3) == shard_files(backwards, 3)


@pytest.mark.parametrize("value,expected", [("1/2", (0, 2)), ("2/2", (1, 2)), ("3/4", (2, 4))])
def test_reads_k_of_n(value, expected):
    assert parse_shard(value) == expected


@pytest.mark.parametrize("value", ["0/2", "3/2", "2", "a/b", "1/0", "-1/2"])
def test_refuses_a_bad_shard(value):
    with pytest.raises(ValueError):
        parse_shard(value)
