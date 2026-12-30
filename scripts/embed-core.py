#!/usr/bin/env python3
"""Embed scripts/netroute.ps1 into src/core-script.ts so the packaged NSH app
can materialize the PowerShell core in its own data directory at runtime."""

from pathlib import Path
import json

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "scripts" / "netroute.ps1"
OUT = ROOT / "src" / "core-script.ts"

script = SRC.read_text(encoding="utf-8-sig")
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(
    "// Generated from scripts/netroute.ps1 by scripts/embed-core.py. Do not edit by hand.\n"
    f"export const CORE_SCRIPT = {json.dumps(script, ensure_ascii=False)};\n",
    encoding="utf-8",
)
print(f"wrote {OUT} ({len(script)} chars)")
