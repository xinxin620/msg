// wf-select.js：工作流选择器公共逻辑层（建于 __MS_WF_TPL__ 之上，四页 workshop/motion/story/canvas 共用）。
// 只管「列表数据 + 派生值」：kind 过滤/token/已选补显/失效判定/选中解析；渲染（native select、story combo、画布卡片菜单）与各页存储写回留各页。
// kind 语义同模板页：image＝图片，text＝文本，audio＝音频，其余（含缺省）＝视频；"all"＝不过滤（画布节点通用，每项带类型角标）。
// 失效门禁：tpl 项＝表载成且 resolve 不出才算删（不看 kind→跨 kind 老选择不清）；裸 path＝列表确实拿到才判（ComfyUI 未就绪不抹选择）。
// rawLoaded 传「本轮列表读成了」（workshop `comfy.listed`／motion `wfList.length>0`），**别传 ready**：ready 常先于 await 置真且期间强制渲染，
// 空列表下判裸 path＝把用户选择误清、再被「回落首项」填成默认（＝刷新变默认的那类 bug）。
(() => {
  "use strict";
  const TPL = () => window.__MS_WF_TPL__;
  const TPL_GROUP = "工作流模板";
  const RAW_GROUP = "原始工作流";
  const KIND_LABEL = { image: "图片", text: "文本", audio: "音频", video: "视频" };
  const kindOf = (t) => (KIND_LABEL[t && t.kind] ? t.kind : "video");
  const kindBadge = (kind) => KIND_LABEL[kind] || "视频";

  function tokenLabel(templates, tok) {
    const hit = TPL() && TPL().resolve(templates, tok);
    return hit ? `${hit.tpl.name} · ${hit.mode.label || ("模式" + (hit.modeIdx + 1))}` : String(tok || "");
  }
  // 归一化下拉项 [{value,label,title,group,badge,tpl,mode,modeIdx}]（形状兼容 story comboSelect 入参）。
  // saved 不在本页列表＝补显一项（tpl 需可解析；裸 path 仅 keepBare——workshop/motion 未就绪时靠它保住选择）；
  // 位置由 savedFirst 控制（story/canvas 队头、workshop/motion 队尾）。tpl 解析不出不补（isInvalid 负责清）。
  function buildItems({ kind, templates, raws, saved, savedFirst, keepBare }) {
    const T = TPL();
    const out = [];
    for (const t of templates || []) {
      if (kind !== "all" && kindOf(t) !== kind) continue;
      (t.modes || []).forEach((m, i) => out.push({
        value: T ? T.token(t.id, i) : `tpl:${t.id}@${i}`,
        label: `${t.name} · ${m.label || ("模式" + (i + 1))}`,
        title: m.path, group: TPL_GROUP, badge: kindBadge(t.kind), tpl: t, mode: m, modeIdx: i,
      }));
    }
    for (const w of raws || []) out.push({ value: w.path, label: w.name, title: w.path, group: RAW_GROUP, badge: "" });
    const tok = String(saved || "");
    if (tok && !out.some((o) => o.value === tok)) {
      let item = null;
      if (tok.startsWith("tpl:")) {
        const hit = T && T.resolve(templates, tok);
        if (hit) item = { value: tok, label: tokenLabel(templates, tok), title: hit.path, group: TPL_GROUP, badge: kindBadge(hit.tpl.kind), tpl: hit.tpl, mode: hit.mode, modeIdx: hit.modeIdx };
      } else if (keepBare) {
        item = { value: tok, label: tok, title: tok, group: RAW_GROUP, badge: "" };
      }
      if (item) { if (savedFirst) out.unshift(item); else out.push(item); }
    }
    return out;
  }
  // 选中解析：裸 path 原样；tpl 命中→真实 path + auth 默认（null＝本页不覆写）；tpl 已删→path 空串（调用方回落）。
  function resolveSelection(sel, templates) {
    const T = TPL();
    const raw = String(sel || "");
    if (!raw || !raw.startsWith("tpl:")) return { hit: null, path: raw, auth: null };
    const hit = T && T.resolve(templates, raw);
    return hit ? { hit, path: hit.path, auth: T.authDef(hit.mode) } : { hit: null, path: "", auth: null };
  }
  // ctx = { templates, tplLoaded, rawPaths(Set|数组), rawLoaded }
  function isInvalid(sel, ctx) {
    const raw = String(sel || "");
    if (!raw) return false;
    const T = TPL();
    if (raw.startsWith("tpl:")) return !!(ctx.tplLoaded && T) && !T.resolve(ctx.templates, raw);
    if (!ctx.rawLoaded) return false;
    const set = ctx.rawPaths instanceof Set ? ctx.rawPaths : new Set(ctx.rawPaths || []);
    return !set.has(raw);
  }

  window.__MS_WF_SELECT__ = { TPL_GROUP, RAW_GROUP, kindBadge, tokenLabel, buildItems, resolveSelection, isInvalid };
})();
