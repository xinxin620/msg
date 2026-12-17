#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""文档体检：体积 / 单行 / 版本标注 / 重复键。超标 exit 2，回灌给正在写文档的会话。

  python docs/lint.py            # 查全部
  python docs/lint.py <file>...  # 只查指定文件（hook 用）
"""
import re, sys, os, glob

CAP = {  # 上限（字节）：入口每轮注入，必须小
    "AGENTS.md": 8192,
    "README.md": 6144,
    "MEMORY.md": 3072,          # 自动记忆索引（仓库内同名文件已迁 docs/conventions.md）
}
DEF_AP = 8192                   # docs/accept/*.md（按域可路由，非每轮注入）
DEF = 12288                     # 其他 doc
LINE_MAX = 300
# ?v= 是缓存版本号约定本身（文档要写它），不列为变更标注；真实流水账靠 20\d{6} 日期捕获
VER = re.compile(r"(?<!\d)20\d{6}(?:-\d+)?|此前|原先|现已|本次(?:新增|修复)|改前版本")
KEY = re.compile(r"`(manshiguang:[\w:-]+)`")
# CustomEvent / BroadcastChannel 名不是存储键（属代码标识符，允许出现在域文档里）
EVENT_NAME_HINT = re.compile(r"Event|BroadcastChannel|addEventListener|dispatch|派发|监听|postMessage|广播")
KEY_OWNER = "docs/keys.md"

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def root_of(p):
    """被检文件自己的仓库根：hook 可能从主检出跑来检 worktree 文件，
    按脚本位置算 rel 会让 docs/keys.md 的属主豁免失配（误报复述键名）。"""
    d = os.path.dirname(os.path.abspath(p))
    while True:
        if os.path.isfile(os.path.join(d, "AGENTS.md")) and os.path.isdir(os.path.join(d, "docs")):
            return d
        parent = os.path.dirname(d)
        if parent == d:
            return ROOT
        d = parent


def cap_of(p):
    n = os.path.basename(p)
    if n in CAP:
        return CAP[n]
    if "accept" in p.replace("\\", "/").split("/"):
        return DEF_AP
    return DEF


def check(p):
    s = open(p, encoding="utf-8", errors="replace").read()
    rel = os.path.relpath(p, root_of(p)).replace("\\", "/")
    bad = []
    b = len(s.encode("utf-8"))
    if b > cap_of(p):
        bad.append(f"{b}B > 上限 {cap_of(p)}B")
    long = [(i + 1, len(l)) for i, l in enumerate(s.splitlines()) if len(l) > LINE_MAX]
    if long:
        n, L = max(long, key=lambda x: x[1])
        bad.append(f"{len(long)} 行 >{LINE_MAX} 字符（最长 L{n}={L}）")
    vs = VER.findall(s)
    if vs:
        bad.append(f"版本/变更标注 {len(vs)} 处：{', '.join(dict.fromkeys(vs))[:80]}")
    if rel != KEY_OWNER and rel != "AGENTS.md":
        lines = s.splitlines()
        keys = [m.group(1) for ln in lines for m in KEY.finditer(ln)
                if not EVENT_NAME_HINT.search(ln)]
        if keys:
            bad.append(f"复述键名 {len(keys)} 处（键位只在 {KEY_OWNER}）：{', '.join(dict.fromkeys(keys))[:60]}")
    return rel, b, bad


def main():
    files = sys.argv[1:] or (
        [p for p in ("AGENTS.md", "README.md", "MEMORY.md") if os.path.exists(os.path.join(ROOT, p))]
        + glob.glob(os.path.join(ROOT, "docs", "*.md"))
        + glob.glob(os.path.join(ROOT, "docs", "accept", "*.md"))
    )
    out, badany = [], False
    for f in files:
        if not f.endswith(".md") or not os.path.exists(f):
            continue
        rel, b, bad = check(f)
        out.append(f"{b:7}B {rel}" + ("" if not bad else "\n    ! " + "\n    ! ".join(bad)))
        badany |= bool(bad)
    print("\n".join(out))
    if badany:
        print("\n修：删版本号/变更叙述；重复键压成一行引用 docs/keys.md；长段拆节或改表格；"
              "腾空间靠删旧条目不靠新开文件。", file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
