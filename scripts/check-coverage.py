#!/usr/bin/env python3
"""Fail if NSH LCOV line coverage is below the threshold (default 75%)."""

from pathlib import Path
import sys

path = Path(sys.argv[1] if len(sys.argv) > 1 else ".nsh/coverage/lcov.info")
threshold = float(sys.argv[2]) if len(sys.argv) > 2 else 75.0

if not path.is_file():
    print(f"coverage report not found: {path}", file=sys.stderr)
    sys.exit(2)

lf = lh = 0
for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
    if line.startswith("LF:"):
        lf += int(line[3:])
    elif line.startswith("LH:"):
        lh += int(line[3:])

pct = (100.0 * lh / lf) if lf else 0.0
print(f"line coverage: {lh}/{lf} = {pct:.1f}% (threshold {threshold:.0f}%)")
sys.exit(0 if pct >= threshold else 1)
