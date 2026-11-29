"""Coordinate linked worktrees with the original Mini conformance lock."""
import fcntl
import subprocess
from contextlib import contextmanager
from pathlib import Path


@contextmanager
def gpu_slot(root, wait=True):
    primary = subprocess.check_output(['git', 'worktree', 'list', '--porcelain', '-z'], cwd=root)
    directory = Path(primary.split(b'\0', 1)[0].removeprefix(b'worktree ').decode())
    path = directory / 'artifacts/conformance/campaign/gpu.lock'
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('a+') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
