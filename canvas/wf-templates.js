// wf-templates.js：工作流虚拟模板公共层（data/wf-templates.json，templates 页维护）。
// 五页（canvas/story/motion/workshop/templates）共用；story-img.js 的同名 API 薄转发到这里，画布页不加载 story-img 也直接用本模块。
// 模板模式 token＝`tpl:<模板id>@<模式序号>`，裸 path＝原始工作流；offGroups/参数覆写/置顶一律按解析后真实 path 分桶。
// fields[]＝参数白名单（配了才显示）：空＝各页不露任何参数（生成走文件原值+def 兜底）；{nodeId,key,label,def}：def＝模板默认值（面板基线+提交兜底），未设＝沿用工作流文件原值。
// groups[]＝分组白名单（配了才显示）：空＝各页不显分组胶囊（生成全听文件旁路态）；{name,def}：def＝true启用/false关闭（缺省启用）。
// auth＝「以传入素材为准」（配了才显示，同 fields/groups）：缺省＝各页不显该行（生成沿用本页现值/默认）；true/false＝显行且选入即物化默认，之后用户可改。分组的 def 同在**选入模板那一刻物化**进各页桶里。
(() => {
  "use strict";
  let cache = null; // { list, at }

  async function load(force) {
    if (!force && cache && Date.now() - cache.at < 60 * 1000) return cache.list;
    let list = [];
    try {
      const resp = await fetch("../data/wf-templates.json", { cache: "no-store" });
      if (resp.ok) {
        const parsed = JSON.parse(await resp.text());
        if (Array.isArray(parsed)) {
          list = parsed.filter((t) => t && t.id && Array.isArray(t.modes))
            .map((t) => ({ ...t, modes: t.modes.filter((m) => m && m.path) }));
        }
      }
    } catch (_) { /* 文件缺失/服务未起＝没模板 */ }
    cache = { list, at: Date.now() };
    return list;
  }
  function token(id, modeIdx) { return `tpl:${id}@${modeIdx}`; }
  // token → { tpl, modeIdx, mode, path }；非模板 token 或模板/模式已被删 → null（调用方回落裸 path）
  function resolve(list, tok) {
    if (!tok || !String(tok).startsWith("tpl:")) return null;
    const [id, idxRaw] = String(tok).slice(4).split("@");
    const tpl = (list || []).find((t) => t.id === id);
    const modeIdx = Number(idxRaw);
    const mode = tpl && tpl.modes[modeIdx];
    return tpl && mode ? { tpl, modeIdx, mode, path: mode.path } : null;
  }
  // 白名单过滤（配了才显示）：fields 空＝一项不露（生成走文件原值+def 兜底）；否则按 nodeId+key 交集，顺序与中文名以白名单为准；
  // 命中 def ≠ null 时把面板基线 value 换成模板默认值（消费端「清空覆写」即回落到它）。
  // 返回 { list, missing }：missing＝白名单声明了但当前字段列表没有的项（工作流改了/组被关），UI 提示用。
  function filterFields(fields, schemaFields) {
    if (!Array.isArray(schemaFields) || !schemaFields.length) return { list: [], missing: [] };
    const byId = new Map(fields.map((f) => [`${f.nodeId}:${f.key}`, f]));
    const list = [];
    const missing = [];
    for (const s of schemaFields) {
      const f = byId.get(`${s.nodeId}:${s.key}`);
      if (!f) { missing.push(`${s.label || s.key}（节点 ${s.nodeId}）`); continue; }
      const o = {};
      if (s.label) o.label = s.label;
      if (s.def != null && s.def !== "") {
        o.value = s.def;
        if ("baseValue" in f) o.baseValue = s.def; // 画布面板基线读 baseValue（currentParamValue 回落）
      }
      list.push(Object.keys(o).length ? { ...f, ...o } : f);
    }
    return { list, missing };
  }
  // 提交兜底：白名单 def 垫底，用户覆写（非空值）逐 key 覆盖 → { nodeId:{key:value} } 供 applyEdits。
  // 空串/null 的覆写视为「清除」，回落到 def/文件原值；applyEdits 对 prompt 里不存在的 nodeId/key 静默跳过。
  function mergeEdits(mode, userEdits) {
    const out = {};
    for (const s of (mode && mode.fields) || []) {
      if (s.def == null || s.def === "") continue;
      out[s.nodeId] = { ...(out[s.nodeId] || {}), [s.key]: s.def };
    }
    for (const [nodeId, values] of Object.entries(userEdits || {})) {
      if (!values || typeof values !== "object") continue;
      for (const [key, v] of Object.entries(values)) {
        if (v === "" || v == null) continue;
        out[nodeId] = { ...(out[nodeId] || {}), [key]: v };
      }
    }
    return out;
  }
  const groupNames = (mode) => (((mode && mode.groups) || []).map((g) => (typeof g === "string" ? g : g && g.name)).filter(Boolean));
  // 面板胶囊（配了才显示）：groups 空＝不显任何胶囊（生成全听文件旁路态）；否则按模板顺序只显文件里存在的组
  function visibleGroups(mode, groups) {
    const wl = groupNames(mode);
    if (!wl.length) return [];
    const set = new Set(groups || []);
    return wl.filter((n) => set.has(n));
  }
  // 选入模板时 offGroups 初值：非白名单组听文件旁路态（seed 原样），白名单组按 def（false＝关，其余＝开）。
  // mode.groups 空＝全组非白名单，原样返回 seed（胶囊不显，生成听文件）。
  function seedOff(mode, groups, seed) {
    const s = Array.isArray(seed) ? seed.slice() : [];
    const schema = (mode && mode.groups) || [];
    const wl = groupNames(mode);
    if (!wl.length) return s;
    const inWl = new Set(wl);
    const present = new Set(Array.isArray(groups) ? groups : s);
    const off = s.filter((n) => !inWl.has(n));
    for (const g of schema) {
      const name = typeof g === "string" ? g : g && g.name;
      if (name && g && g.def === false && present.has(name)) off.push(name);
    }
    return off;
  }
  function authDef(mode) {
    const a = mode && mode.auth;
    return a === true || a === false ? a : null;
  }
  // 生成/面板统一口径：白名单组听用户记录（userOff∩白名单），未勾进白名单的组自动回落文件旁路态（seed∩非白名单）——
  // 旧脏数据（以前手关、现不在白名单）不再生效。groups 空＝全听文件（seed∩现存组），用户记录不掺和。
  function effectiveOff(mode, groups, seed, userOff) {
    const u = Array.isArray(userOff) ? userOff : [];
    const wl = groupNames(mode);
    const inWl = new Set(wl);
    const present = new Set(Array.isArray(groups) ? groups : []);
    const off = u.filter((n) => inWl.has(n));
    for (const n of (Array.isArray(seed) ? seed : [])) if (!inWl.has(n) && (!present.size || present.has(n))) off.push(n);
    return off;
  }
  window.__MS_WF_TPL__ = { load, token, resolve, filterFields, mergeEdits, visibleGroups, seedOff, authDef, effectiveOff };
})();
