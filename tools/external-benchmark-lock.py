"""Serialize the headless run with the Mini's conformance and performance jobs."""
from mini_gpu import gpu_slot
import os
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parents[1]
with gpu_slot(root):
    env = dict(os.environ, REFRAL_TEST="1", REFRAL_BENCHMARK="1")
    raise SystemExit(subprocess.call(["node", "tools/external-benchmarks.mjs"], cwd=root, env=env))
