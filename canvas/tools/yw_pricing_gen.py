#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""重抓云雾价目 → 生成 canvas/yunwu-pricing.js 的 IMG 块。

用法：
  python canvas/tools/yw_pricing_gen.py _scratch/pricing_raw.json        # 看 diff/告警，不落盘
  python canvas/tools/yw_pricing_gen.py _scratch/pricing_raw.json --write # 就地替换 IMG 块

抓数（无鉴权）：curl -s https://www.openlux.ai/api/pricing > _scratch/pricing_raw.json
筛选口径：quota_type==1 且 model_type==图像（与 yunwu-pricing.js 头注释一致）。
机械字段（model/usd/groups）自动重生成；gres 是从云雾卡片正文手抄的分辨率，脚本按 model 名原样保留、
新模型留空手补——绝不套公式（高档倍率≠支持分辨率）。
"""
import json, re, sys, io

PRICING = "canvas/yunwu-pricing.js"


ENTRY_RE = r'\{ model: "([^"]+)", usd: ([0-9.]+), groups: \[([^\]]*)\](?:,\s*gres: (\{[^}]*\}))? \}'


def load_entries(js):
    """解析现有 IMG 块 -> (entries, span)。entry 含 raw_line（原行含行尾注释）。"""
    m = re.search(r"const IMG = \[(.*?)\n  \];", js, re.S)
    if not m:
        sys.exit("找不到 const IMG = [...] 块，检查 yunwu-pricing.js")
    body = m.group(1)
    out = []
    for line in body.splitlines():
        e = re.search(ENTRY_RE, line)
        if e:
            out.append({"model": e.group(1), "usd": e.group(2), "groups": e.group(3),
                        "gres": e.group(4), "raw": line.strip()})
    return out, m.span(1)


def rows_from_snapshot(raw):
    want = {}
    for r in raw["data"]:
        if r.get("quota_type") == 1 and str(r.get("model_type")) == "图像":
            groups = r.get("enable_groups") or []
            usd = r.get("model_price") or r.get("unit_price")
            # usd<=0 的是子操作行（mj_custom_zoom/mj_inpaint 等），无独立牌价不进表
            if not usd or float(usd) <= 0 or not groups:
                continue
            want[r["model_name"]] = (usd, groups)
    return want


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    snap_path, write = sys.argv[1], "--write" in sys.argv
    raw = json.load(open(snap_path, encoding="utf-8"))
    js = open(PRICING, encoding="utf-8").read()
    old, span = load_entries(js)
    old_by = {e["model"]: e for e in old}
    want = rows_from_snapshot(raw)

    added = [m for m in want if m not in old_by]
    removed = [e["model"] for e in old if e["model"] not in want]

    def groups_match(e):
        return [g.strip().strip(chr(34)) for g in e["groups"].split(",")] == list(want[e["model"]][1])

    changed = []
    for e in old:
        if e["model"] not in want:
            continue
        usd = want[e["model"]][0]
        if abs(float(e["usd"]) - float(usd)) > 1e-9:
            changed.append(f"  ~ 改价 {e['model']}  {e['usd']} → {usd}")
        if not groups_match(e):
            changed.append(f"  ~ 改组 {e['model']}  快照新增/变动分组，请核对 gres 是否仍准")

    print(f"快照图像模型 {len(want)} / 现有 IMG {len(old)}")
    for m in added:
        print(f"  + 新模型 {m}  usd={want[m][0]}  → gres 手抄卡片正文后补")
    for m in removed:
        print(f"  - 快照无此模型 {m}（若是手排除的子操作如 mj_*，忽略此行）")
    for line in changed:
        print(line)
    if not (added or removed or changed):
        print("  无差异")

    # 保序生成新块：旧顺序里模型还在快照 → 无变化整行原样保留（含手写的行尾截图注释）；
    # 有变化只换 usd/groups，gres 与注释照旧带过来。快照新增的模型追加在末尾，gres 留空手补。
    lines = []
    for e in old:
        name = e["model"]
        if name not in want:
            continue
        usd, groups = want[name]
        same = (abs(float(e["usd"]) - float(usd)) < 1e-9
                and [g.strip().strip(chr(34)) for g in e["groups"].split(",")] == list(groups))
        if same:
            lines.append("    " + e["raw"])
            continue
        src = f'{{ model: "{name}", usd: {usd}, groups: [{", ".join(chr(34)+g+chr(34) for g in groups)}]'
        if e["gres"]:
            src += ", gres: " + e["gres"]
        src += " }"
        tail = re.search(r'\}\s*(//.*)$', e["raw"])
        lines.append("    " + src + (",   " + tail.group(1) if tail else ","))
    for name in added:
        usd, groups = want[name]
        src = f'{{ model: "{name}", usd: {usd}, groups: [{", ".join(chr(34)+g+chr(34) for g in groups)}] }},'
        lines.append("    " + src)
    new_body = "\n" + "\n".join(lines)
    new_js = js[:span[0]] + new_body + js[span[1]:]

    if write and new_js != js:
        open(PRICING, "w", encoding="utf-8").write(new_js)
        print(f"已写入 {PRICING}（IMG 条目 {len(lines)}）")
    elif write:
        print("内容无变化，未写盘")
    else:
        print("\n未落盘。核对无误后加 --write；新模型的 gres 需在 --write 后手补。")


if __name__ == "__main__":
    main()
