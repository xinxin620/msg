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
try:
    if os.path.commonpath([os.path.abspath(p), ROOT]) != ROOT:
        sys.exit(0)  # 仓库外的 .md（如自动记忆）不归本库管
except ValueError:
    sys.exit(0)     # 不同盘符

# exit 2 时模型只看得到 stderr：把 lint 报告（stdout）一并转进 stderr 回灌；强制 UTF-8 防 GBK 乱码
env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
r = subprocess.run([sys.executable, os.path.join(HERE, "lint.py"), p],
                   cwd=ROOT, capture_output=True, text=True, encoding="utf-8", env=env)
if r.returncode:
    sys.stderr.write(r.stdout + "\n" + r.stderr)
sys.exit(r.returncode)
