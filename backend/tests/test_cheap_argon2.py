"""The suite's cheap password hasher (tests/conftest.py, cheap_argon2)."""

import argon2

from app.security import passwords
from tests.conftest import CHEAP_HASHER


def test_ordinary_tests_hash_with_the_cheap_parameters():
    assert passwords._hasher is CHEAP_HASHER
    params = argon2.extract_parameters(passwords._hasher.hash("harbour-lantern-quietly-71"))
    assert params.type == argon2.Type.ID  # still real Argon2id, only cheaper
