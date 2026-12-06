"""Run a local native verification command under the shared Mini GPU lock."""
import subprocess
import sys
from pathlib import Path

from mini_gpu import gpu_slot

root = Path(__file__).resolve().parents[1]
with gpu_slot(root):
    raise SystemExit(subprocess.call(["node", *sys.argv[1:]], cwd=root))
