#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""PostToolUse hook：Write/Edit 后只体检刚写的那个 .md（stdin 收 hook JSON）。"""
import json, os, sys, subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

try:
    ev = json.load(sys.stdin)
    p = (ev.get("tool_input") or {}).get("file_path") or ""
except Exception:
    sys.exit(0)

if not p.endswith(".md") or not os.path.exists(p):
    sys.exit(0)
if os.path.commonpath([os.path.abspath(p), ROOT]) != ROOT:
    sys.exit(0)

r = subprocess.run([sys.executable, os.path.join(HERE, "lint.py"), p], cwd=ROOT)
sys.exit(r.returncode)
