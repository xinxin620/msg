(() => {
  "use strict";

  // 云雾（OpenLux）图片按次价目 + 分组计价：唯一实现，四页共用（canvas/index、canvas/settings、
  // story/index、motion/index），形态对齐 comfy-pool.js（window.__MS_YUNWU__ + module.exports 冒烟）。
  //
  // 为什么单独成文件：云雾一个模型有多条供应线路（「分组/通道」），价格＝牌价×分组倍率，
  // 同一模型不同分组差近 10 倍。画布用量估算与导演台模型下拉都要按同一分组口径算钱，
  // 抄两份必然漂移（Grsai 表已经吃过「改两处同改」的亏），所以收口到这里。
  //
  // 数据来源（2026-12-11 抓自云雾公开接口，无鉴权）：
  //   牌价/分组归属：https://www.openlux.ai/api/pricing  （quota_type=1 且 model_type=图像）
  //   分组倍率：同站定价页内嵌 group_ratio 字段
  //   校验：倍率×牌价 与用户控制台「分组价格」截图逐条吻合（0.16×0.07353=0.0118 等）
  //
  // 币种：牌价是美元，按用户口径 ×6.7 折成人民币入库，与 Grsai 表同币种（合计仍单币种）。
  // 汇率是**写死常量**，不是实时汇率——云雾改价或汇率波动都要重抄，故花费一律标「估算」。
  //
  // 重要边界：画布/导演台请求云雾时**不带分组参数**（bundle 与补丁都只发 Authorization），
  // 实际走哪个分组由云雾按 API Key 服务端决定。所以本模块的「分组」只是**计价口径**，
  // 不是路由器——切档只改显示单价与估算，不改变真实扣费线路。绝不假装能选路。

  const GROUP_KEY = "manshiguang:canvas-yunwu-group";
  const RATE = 6.7;
  const AUTO = "auto";   // 智能路由：取该模型最低倍率分组（≈实付下限）
  const LIST = "list";   // 牌价档：不乘倍率（未分组上限，实际几乎不会按这个扣）

  // 分组倍率（公开 group_ratio，仅列图片模型用到的）
  const RATIO = {
    "Aistudio-Gemini-1": 0.17647, "Aistudio-Gemini-2": 0.26471, "Aistudio-Gemini-3": 0.44118, "Aistudio-Gemini-4": 0.95589,
    "Alibaba-1": 0.5, "Alibaba-2": 0.75, "Alibaba-3": 1.1, "Alibaba-image-1": 0.65, "Alibaba-image-2": 0.8,
    "Audio&Video-2": 0.8, "Discounted-Banana-1": 0.07353, "Discounted-Banana-2": 0.10295,
    "Gpt-Image-1": 0.07353, "Gpt-Image-2": 0.09192, "Gpt-Image-3": 0.13787, "MJ-3": 0.147,
    "Pix-CN-1": 0.7, "Pix-GL-1": 0.7, "Special-Muse-1": 0.4412, "Vertex-Gemini-2": 0.3, "Vertex-Gemini-3": 0.9,
    "Vidu-2": 0.8, "Volcengine-1": 0.5, "Volcengine-2": 0.75, "Volcengine-3": 1.1,
    "Volcengine-image-1": 0.74, "Volcengine-image-2": 0.85, "Xai-Grok-1": 0.44118,
  };

  // 图片·按次模型表。usd＝牌价，groups＝该模型可用分组，gres＝云雾描述里**逐组写明**的支持分辨率。
  // gres 只抄描述点名的（云雾原文确实按分组区分分辨率，如「gpt-image-2分组支持1k、2k、4k」），
  // 没点名的模型/分组一律不填＝不显示，绝不按分组名反推。
  const IMG = [
    { model: "doubao-seedream-3-0-t2i-250415", usd: 0.015, groups: ["Volcengine-1", "Volcengine-2", "Volcengine-3"] },
    { model: "doubao-seedream-4-0-250828", usd: 0.03, groups: ["Volcengine-1", "Volcengine-2", "Volcengine-3"] },
    { model: "doubao-seedream-4-5-251128", usd: 0.0375, groups: ["Volcengine-1", "Volcengine-2"] },
    { model: "doubao-seedream-5-0-260128", usd: 0.033, groups: ["Volcengine-1", "Volcengine-2"] },
    { model: "doubao-seedream-5-0-pro-260628", usd: 0.001471, groups: ["Volcengine-image-1"] },
    { model: "doubao-seedream-5-5-261028", usd: 0.01, groups: ["Volcengine-image-2"] },
    { model: "gemini-2.5-flash-image", usd: 0.15, groups: ["Aistudio-Gemini-1", "Aistudio-Gemini-2", "Aistudio-Gemini-3", "Aistudio-Gemini-4", "Vertex-Gemini-2", "Vertex-Gemini-3"] },
    { model: "gemini-3-pro-image", usd: 0.33, groups: ["Aistudio-Gemini-1", "Aistudio-Gemini-2", "Aistudio-Gemini-3", "Aistudio-Gemini-4", "Discounted-Banana-1", "Discounted-Banana-2", "Vertex-Gemini-2", "Vertex-Gemini-3"] },
    { model: "gemini-3-pro-image-preview", usd: 0.33, groups: ["Aistudio-Gemini-1", "Aistudio-Gemini-2", "Aistudio-Gemini-3", "Aistudio-Gemini-4", "Discounted-Banana-1", "Discounted-Banana-2", "Vertex-Gemini-2", "Vertex-Gemini-3"] },
    { model: "gemini-3.1-flash-image", usd: 0.1655, groups: ["Aistudio-Gemini-2", "Aistudio-Gemini-3", "Aistudio-Gemini-4", "Discounted-Banana-1", "Discounted-Banana-2", "Vertex-Gemini-2", "Vertex-Gemini-3"] },
    { model: "gemini-3.1-flash-image-preview", usd: 0.1655, groups: ["Aistudio-Gemini-1", "Aistudio-Gemini-2", "Aistudio-Gemini-3", "Aistudio-Gemini-4", "Discounted-Banana-1", "Discounted-Banana-2", "Vertex-Gemini-2", "Vertex-Gemini-3"] },
    { model: "gemini-3.1-flash-lite-image", usd: 0.12923, groups: ["Aistudio-Gemini-3", "Aistudio-Gemini-4", "Vertex-Gemini-2", "Vertex-Gemini-3"] },
    { model: "gemini-nano-banana-2.1", usd: 0.12923, groups: ["Aistudio-Gemini-2", "Aistudio-Gemini-3", "Aistudio-Gemini-4", "Discounted-Banana-1", "Discounted-Banana-2", "Vertex-Gemini-2", "Vertex-Gemini-3"] },
    { model: "gemini-nano-banana-3", usd: 0.12923, groups: ["Aistudio-Gemini-3", "Aistudio-Gemini-4", "Discounted-Banana-1", "Discounted-Banana-2", "Vertex-Gemini-3"] },
    { model: "gpt-image-2-c", usd: 0.12, groups: ["Gpt-Image-1", "Gpt-Image-2", "Gpt-Image-3"], gres: { "Gpt-Image-1": "1K", "Gpt-Image-2": "1K/2K/4K", "Gpt-Image-3": "1K" } },
    { model: "gpt-image-2.5-flare-c", usd: 0.16, groups: ["Gpt-Image-1", "Gpt-Image-2", "Gpt-Image-3"], gres: { "Gpt-Image-1": "1K", "Gpt-Image-2": "1K/2K/4K", "Gpt-Image-3": "1K/2K/4K" } },
    { model: "gpt-image-2.5-sunburst-c", usd: 0.16, groups: ["Gpt-Image-1", "Gpt-Image-2", "Gpt-Image-3"], gres: { "Gpt-Image-1": "1K", "Gpt-Image-2": "1K/2K/4K", "Gpt-Image-3": "1K/2K/4K" } },
    { model: "gpt-image-2.6-flare-c", usd: 0.16, groups: ["Gpt-Image-1", "Gpt-Image-2", "Gpt-Image-3"] },
    { model: "gpt-image-2.6-sunburst-c", usd: 0.16, groups: ["Gpt-Image-1", "Gpt-Image-2", "Gpt-Image-3"] },
    { model: "grok-imagine-image", usd: 0.02, groups: ["Xai-Grok-1"] },
    { model: "mj_blend", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_high_variation", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_imagine", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_low_variation", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_modal", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_pan", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_reroll", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_upload", usd: 0.003, groups: ["MJ-3"] },
    { model: "mj_upscale", usd: 0.15, groups: ["MJ-3"] },
    { model: "mj_variation", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_zoom", usd: 0.3, groups: ["MJ-3"] },
    { model: "muse-image", usd: 0.01, groups: ["Special-Muse-1"] },
    { model: "pixverse-image-template", usd: 0.001471, groups: ["Audio&Video-2", "Pix-CN-1", "Pix-GL-1"] },
    { model: "qwen-image-2.0-2026-03-03", usd: 0.029412, groups: ["Alibaba-image-1"] },
    { model: "qwen-image-3.0", usd: 0.001, groups: ["Alibaba-image-2"] },
    { model: "qwen-image-3.0-pro", usd: 0.001, groups: ["Alibaba-image-2"] },
    { model: "qwen-image-max", usd: 0.075, groups: ["Alibaba-image-1"] },
    { model: "qwen-image-max-2025-12-30", usd: 0.075, groups: ["Alibaba-image-1"] },
    { model: "vidu-image-q2", usd: 0.0016, groups: ["Vidu-2"] },
    { model: "z-image-turbo", usd: 0.015, groups: ["Alibaba-1", "Alibaba-2", "Alibaba-3"] },
  ];

  // 画布 bundle 写死的 4 条云雾预设（用户实测≈实付价）。仅在「智能路由」档保留，
  // 且允许前缀命中（云雾按尺寸换名，如 gemini-3.1-flash-image → …-preview-4k）。
  const PRESET = {
    "gemini-3-pro-image-preview": { unit: 0.16, label: "元/张" },
    "gemini-3.1-flash-image": { unit: 0.082, label: "元/张" },
    "gpt-image-2.5-sunburst-c": { unit: 0.15, label: "元/张" },
    "gpt-image-2-c": { unit: 0.11, label: "元/次" },
  };

  const GROUPS = [...new Set(IMG.flatMap((e) => e.groups))].sort();
  const round4 = (n) => Math.round(n * 1e4) / 1e4;
  const find = (model) => IMG.find((e) => e.model === String(model || "").trim()) || null;

  // 该模型在当前档实际生效的分组名（auto→最低倍率组；指定组不可用→回落最低组）。
  function effectiveGroup(entry, group) {
    const usable = entry.groups.filter((g) => g in RATIO);
    if (!usable.length) return "";
    if (group && group !== AUTO && group !== LIST && usable.includes(group)) return group;
    return usable.reduce((a, b) => (RATIO[b] < RATIO[a] ? b : a));
  }

  // 元单价：牌价×倍率×汇率。LIST 档不乘倍率（牌价上限）。表里没有返回 null（调用方不显示，不猜）。
  function unit(model, group) {
    const entry = find(model);
    if (!entry) return null;
    if (group === LIST) return round4(entry.usd * RATE);
    const g = effectiveGroup(entry, group);
    return g ? round4(entry.usd * RATIO[g] * RATE) : round4(entry.usd * RATE);
  }

  // 逐组写明的支持分辨率：只有「显式选了某个分组且描述点名过该组」才返回，auto/牌价档返回空。
  function res(model, group) {
    const entry = find(model);
    if (!entry || !entry.gres) return "";
    if (!group || group === AUTO || group === LIST) return "";
    return entry.gres[group] || "";
  }

  // 摊成价目表行（host/model/unit/label/source/prefix），供画布 DEFAULT_PRICES 与导演台共用。
  function priceRows(group) {
    const g = group || AUTO;
    return IMG.map((e) => {
      const preset = PRESET[e.model];
      if (preset && g === AUTO) {
        return { host: "openlux", model: e.model, unit: preset.unit, label: preset.label, source: "云雾预设", prefix: true };
      }
      return { host: "openlux", model: e.model, unit: unit(e.model, g), label: "元/次", source: "云雾分组价×6.7", prefix: Boolean(preset) };
    });
  }

  function readGroup() {
    try { return String(localStorage.getItem(GROUP_KEY) || "") || AUTO; } catch { return AUTO; }
  }
  function writeGroup(value) {
    try { localStorage.setItem(GROUP_KEY, value || AUTO); } catch { /* 存不下只影响持久化 */ }
  }

  const api = {
    GROUP_KEY, RATE, AUTO, LIST, RATIO, IMG, PRESET, GROUPS,
    unit, res, priceRows, effectiveGroup, readGroup, writeGroup,
  };
  const target = typeof window !== "undefined" ? window : globalThis;
  target.__MS_YUNWU__ = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
