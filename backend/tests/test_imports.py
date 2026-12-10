"""Every service module imports on its own, in a fresh interpreter.

Two branches merged on 2026-12-10 made services/admin.py import services/gates.py while
gates.py imported audit() from admin.py: the API could not start, and nothing but a full test
run noticed. A fresh process per module catches an import cycle whichever module comes first.
"""

import subprocess
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
SERVICES = sorted(
    p.stem for p in (BACKEND / "app" / "services").glob("*.py") if p.stem != "__init__"
)


@pytest.mark.parametrize("module", ["app.main", *(f"app.services.{name}" for name in SERVICES)])
def test_module_imports_in_a_fresh_interpreter(module: str) -> None:
    # Our own interpreter and a module name built from our own file names: nothing untrusted.
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", f"import {module}"],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr[-2000:]
