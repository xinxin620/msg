(() => {
  "use strict";

  // 出图层：只读复用画布的图片 API 配置（与 model-patch / api-profiles 同源 localStorage），
  // 复刻 model-patch 的 grsai「提交→轮询」与云雾原生「:generateContent / /v1/images/generations」，
  // 让 02「资产确认台」能像画布一样直接出图。不碰画布配置 UI、不另存 Key。
  // 直连被 CORS 拦时回退 server.py 的 /__textapi/proxy，与 story-gen 同一通道。
  // 任何缺配置/失败都 throw new Error(中文)，绝不静默返回空图。

  const PROFILES_KEY = "manshiguang:canvas-api-profiles";
  const SETTINGS_KEY = "canvas-api-settings";
  const CHOICE_KEY = "manshiguang:canvas-model-choice";
  const VENDOR_ID = "yunwu";
  const DEFAULT_BASE_URL = "https://api.openlux.ai/v1";
  const PROXY_PREFIX = "/__textapi/";
  const GENERATE_ENDPOINT = "/v1/api/generate";
  const RESULT_ENDPOINT = "/v1/api/result";
  const POLL_INTERVAL_MS = 2500;
  const POLL_TIMEOUT_MS = 6 * 60 * 1000;

  // ComfyUI 后端：与画布同源的 ComfyUI 设置（manshiguang:canvas-comfyui）+ 工作流，
  // 提交/取图走 server.py 的 /__comfy/ 转发（代理已带 X-MS-Comfy-Key，无需改 ComfyUI 跨源参数）。
  const COMFY_KEY = "manshiguang:canvas-comfyui";
  const COMFY_PROXY = "/__comfy/";
  // 池缺席（漏挂 comfy-pool.js）退本文件旧常量；进池后排队会推高墙钟时间，上限由池统一放宽
  const POOL = () => window.__MS_COMFY_POOL__ || null;
  const COMFY_POLL_MS = 1500;
  const COMFY_TIMEOUT_MS = 10 * 60 * 1000;
  const comfyWaitMs = () => (POOL() ? POOL().TIMEOUTS.storyWaitMs : COMFY_TIMEOUT_MS);
  const COMFY_HELPER = () => window.__MS_COMFY_WORKFLOW__;

  function readJson(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function normalizeBase(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    try {
      const url = new URL(text);
      const path = url.pathname
        .replace(/\/v1\/draw\/.*$/i, "")
        .replace(/\/v1\/images(\/.*)?$/i, "")
        .replace(/\/v1\/api(\/.*)?$/i, "")
        .replace(/\/v1\/chat\/completions$/i, "")
        .replace(/\/v1\/models(\/.*)?$/i, "")
        .replace(/\/v1beta(\/.*)?$/i, "")
        .replace(/\/v1$/i, "")
        .replace(/\/models$/i, "")
        .replace(/\/+$/, "");
      return `${url.origin}${path}`;
    } catch (_) {
      return text.replace(/\/+$/, "");
    }
  }

  /* ===== 图片配置：读画布已建中转（profile）+ builtin 卡真 Key/BaseUrl 兜底 ===== */
  // 只读画布配置、绝不写回（确认台切中转/模型只影响自己出图，画布保持原样）。
  // 勾选≠启用（同画布两态）：候选＝selected−disabled；disabled 缺省＝全启用（旧数据兼容）。
  function enabledSelected(profile) {
    const selected = (Array.isArray(profile?.selectedModels) ? profile.selectedModels : [])
      .map((m) => String(m || "").trim()).filter(Boolean);
    const disabled = new Set((Array.isArray(profile?.disabledModels) ? profile.disabledModels : [])
      .map((m) => String(m || "").trim()));
    return selected.filter((m) => !disabled.has(m));
  }

  function imageProfiles() {
    const stored = readJson(PROFILES_KEY, null);
    const profiles = (Array.isArray(stored?.profiles) ? stored.profiles : []).filter(Boolean);
    return { activeId: stored?.activeId || "", profiles };
  }

  // 当前启用中转（activeId，回退 builtin → 首个）。
  function activeImageProfile() {
    const { activeId, profiles } = imageProfiles();
    return profiles.find((p) => p.id === activeId) || profiles.find((p) => p.builtin) || profiles[0] || null;
  }

  // 某中转（profile）的 base/key（builtin 卡的真 Key/BaseUrlOverride 在 canvas-api-settings.vendorConfigs.yunwu）。
  function transitEndpoint(profile) {
    const settings = readJson(SETTINGS_KEY, null);
    const vendor = settings?.state?.vendorConfigs?.[VENDOR_ID] || {};
    if (profile.builtin) {
      return { base: normalizeBase(vendor.baseUrlOverride || profile.baseUrl || "") || normalizeBase(DEFAULT_BASE_URL), key: vendor.apiKey || profile.apiKey || "" };
    }
    return { base: normalizeBase(profile.baseUrl || ""), key: profile.apiKey || "" };
  }

  // 指定中转 + 指定/自动模型的完整出图配置。modelOverride 缺省时用画布该中转的自动选模型。
  // 返回 { profileId, profileName, base, key, model, family, ready, missing[] }；缺项不 throw。
  function resolveImageConfig(profileId, modelOverride) {
    const { profiles } = imageProfiles();
    let profile = profiles.find((p) => p.id === profileId) || null;
    if (!profile) profile = activeImageProfile(); // 指定中转不存在就回退当前启用
    if (!profile) {
      return { profileId: "", profileName: "", base: "", key: "", model: "", family: "banana", ready: false, missing: ["还没有图片 API 中转，请先到「设置 · API设置」添加并启用一个图片模型"] };
    }
    const { base, key } = transitEndpoint(profile);
    const choice = readJson(CHOICE_KEY, null);
    let model;
    if (modelOverride && String(modelOverride).trim()) model = String(modelOverride).trim();
    else model = pickImageModel(profile, choice);
    const missing = [];
    if (!base) missing.push("接口地址（Base URL）");
    if (!key) missing.push("API 密钥");
    if (!model) missing.push("图片模型名");
    const family = model ? familyOf(model) : "banana";
    return { profileId: profile.id, profileName: profile.name || profile.id, base, key, model, family, ready: missing.length === 0, missing };
  }

  // 确认台「图片 API」中转下拉：列所有已建中转（名称+host），标注当前启用项。
  // t.models＝该中转在设置里「勾选」的图片模型（selectedModels），不是全量 catalog。
  function imageTransits() {
    const { activeId, profiles } = imageProfiles();
    return profiles.map((p) => {
      const t = profileTransit(p);
      t.active = p.id === activeId || (!activeId && !!p.builtin && p.id === (profiles.find((x) => x.builtin) || profiles[0] || {}).id);
      // 从没勾过（旧数据）→ 全量兜底；勾了但全禁用 → 空候选（不再回退全量）
      const picked = Array.isArray(p.selectedModels) && p.selectedModels.length;
      t.models = imageModelCandidates(picked ? enabledSelected(p) : p.modelCatalog);
      return t;
    });
  }

  // 某中转当前自动选的模型（供确认台模型下拉默认值）。
  function transitDefaultModel(profileId) {
    const { profiles } = imageProfiles();
    const profile = profiles.find((p) => p.id === profileId) || activeImageProfile();
    if (!profile) return "";
    return pickImageModel(profile, readJson(CHOICE_KEY, null));
  }

  // 当前启用中转的自动配置（旧 imageConfig 语义，保留给其它调用点）。
  function imageConfig() {
    const active = activeImageProfile();
    return resolveImageConfig(active ? active.id : "", "");
  }

  function pickImageModel(profile, choice) {
    if (profile.builtin) {
      // 云雾内置卡：lastPicked → choice 家族 → 图片卡「模型名」框 → 默认 gpt 家族。
      const last = String(choice?.lastPicked || "");
      if (last && /image|gpt|nano-banana|imagen|flux|seed|sdxl/i.test(last)) return last;
      const fam = choice?.gpt || choice?.banana || "";
      if (fam) return fam;
      const box = String(profile.imageModel || "").trim();
      if (box) return box;
      return "";
    }
    const selected = (Array.isArray(profile.selectedModels) ? profile.selectedModels : [])
      .map((m) => String(m || "").trim())
      .filter(Boolean);
    const catalog = (Array.isArray(profile.modelCatalog) ? profile.modelCatalog : [])
      .map((m) => String(m || "").trim())
      .filter(Boolean);
    // 从没勾过 → 全量兜底（旧口径）；勾了 → 只认启用集（全禁用＝空池，不回退全量）
    const pool = selected.length ? enabledSelected(profile) : catalog;
    const last = String(choice?.lastPicked || "");
    if (last && pool.includes(last)) return last;
    const box = String(profile.imageModel || "").trim();
    if (box && pool.includes(box)) return box;
    if (box) return box; // 框有值即便不在勾选里也先试，失败会中文报错
    return pool[0] || "";
  }

  function familyOf(model) {
    return /gpt-image/i.test(String(model || "")) ? "gpt" : "banana";
  }

  // 画布同款图片模型判定（api-profiles-patch isImageModel 同正则）：中转候选只列图片模型。
  const IMAGE_MODEL_RE = /image|banana|imagen|flux|dall|stable-diffusion|sdxl|seedream|kolors|midjourney|^mj[-_.]|draw|paint|vision/i;
  function imageModelCandidates(models) {
    const list = (Array.isArray(models) ? models : []).map((m) => String(m || "").trim()).filter(Boolean);
    const images = list.filter((m) => IMAGE_MODEL_RE.test(m));
    return images.length ? images : list;
  }

  /* ===== 价目表（画布 usage-meter 同源）：模型下拉追加价格后缀 ===== */
  // 不加载 usage-meter-patch（它挂 DOM、包 fetch 计数，副作用太大）；读同一份价目表
  // localStorage["manshiguang:canvas-usage-prices"]（画布可编辑），没有就用这份默认，
  // 规则与画布 matchPrice 一致：host 命中 + 模型名精确/前缀、最长名优先、未命中显裸名不猜价。
  // 改价要同时改 canvas/usage-meter-patch.js（同一份控制台快照，别只改一处）。
  // 云雾 openlux 行唯一在 canvas/yunwu-pricing.js（__MS_YUNWU__，四页共用）：读同一份「计价分组」
  // localStorage["manshiguang:canvas-yunwu-group"]，按分组实时生成，别在这写死。缺模块时云雾不显示价。
  const PRICE_KEY = "manshiguang:canvas-usage-prices";
  const YW = window.__MS_YUNWU__ || null;
  const DEFAULT_PRICES = [
    { host: "grsai", model: "gpt-image-2.6", unit: 0.03 },
    { host: "grsai", model: "gpt-image-2.6-sunburst", unit: 0.14 },
    { host: "grsai", model: "gpt-image-2.6-flare", unit: 0.13 },
    { host: "grsai", model: "gpt-image-2.5", unit: 0.03 },
    { host: "grsai", model: "gpt-image-2.5-sunburst", unit: 0.14 },
    { host: "grsai", model: "gpt-image-2.5-flare", unit: 0.13 },
    { host: "grsai", model: "gpt-image-2", unit: 0.03 },
    { host: "grsai", model: "gpt-image-2-vip", unit: 0.13 },
    { host: "grsai", model: "nano-banana-3", unit: 0.07 },
    { host: "grsai", model: "nano-banana-2.1", unit: 0.06 },
    { host: "grsai", model: "nano-banana-pro", unit: 0.09 },
    { host: "grsai", model: "nano-banana-2", unit: 0.06 },
    { host: "grsai", model: "nano-banana-2-lite", unit: 0.022 },
    { host: "grsai", model: "nano-banana-fast", unit: 0.022 },
    { host: "grsai", model: "nano-banana-2-cl", unit: 0.3 },
    { host: "grsai", model: "nano-banana-pro-cl", unit: 0.5 },
    { host: "grsai", model: "nano-banana-2-2k-cl", unit: 0.45 },
    { host: "grsai", model: "nano-banana-2-4k-cl", unit: 0.65 },
    { host: "grsai", model: "nano-banana-pro-4k-vip", unit: 0.9 },
    { host: "grsai", model: "nano-banana-pro-vip", unit: 0.5 },
  ];
  function readPriceTable() {
    let list = null;
    try {
      const stored = JSON.parse(localStorage.getItem(PRICE_KEY) || "null");
      if (Array.isArray(stored)) {
        list = stored.filter((e) => e && e.model && Number.isFinite(Number(e.unit))).map((e) => ({
          host: String(e.host || "").trim(), model: String(e.model).trim(), unit: Number(e.unit),
          label: String(e.label || "元/次").trim() || "元/次", prefix: !!e.prefix,
        }));
        if (!list.length) list = null;
      }
    } catch (_) {}
    const base = (list || DEFAULT_PRICES).map((e) => ({ ...e }));
    const rest = base.filter((e) => !/openlux/i.test(e.host));
    return YW ? rest.concat(YW.priceRows(YW.readGroup())) : rest;
  }
  function hostFrom(value) {
    const s = String(value || "");
    try { return new URL(s).host; } catch (_) { return s; }
  }
  // 命中返「（0.12元/次）」，没这条价目表返空串（显裸名，不猜价）——与画布 priceLabel 一致。
  // 名先归一：Grsai 目录里 `-c1`（数字1）与旧抄本的 `-cl`（小写L）是同一模型。
  const normName = (m) => String(m || "").trim().toLowerCase().replace(/-c1$/, "-cl");
  function findPrice(base, model) {
    const h = hostFrom(base);
    const name = normName(model);
    let best = null;
    readPriceTable().forEach((entry) => {
      if (entry.host && !h.includes(entry.host)) return;
      const key = normName(entry.model);
      const hit = name === key || (entry.prefix && name.startsWith(key));
      if (!hit) return;
      if (!best || entry.model.length > best.model.length) best = entry;
    });
    return best;
  }
  function priceLabel(base, model) {
    const best = findPrice(base, model);
    return best ? `（${best.unit}${best.label || "元/次"}）` : "";
  }
  // 分辨率快照（Grsai 控制台卡片抄录）：与 canvas/usage-meter-patch.js 的 DEFAULT_SPECS 同源，
  // **改规格两处同改**。卡片正文没写分辨率的一律不列（lite/fast），绝不按模型名反推；只精确匹配。
  const DEFAULT_RES = [
    { host: "grsai", model: "nano-banana-3", res: "1K/2K/4K" },
    { host: "grsai", model: "gpt-image-2.6", res: "1K" },
    { host: "grsai", model: "gpt-image-2.6-sunburst", res: "1K/2K/4K" },
    { host: "grsai", model: "gpt-image-2.6-flare", res: "1K/2K/4K" },
    { host: "grsai", model: "nano-banana-2.1", res: "1K/2K/4K" },
    { host: "grsai", model: "gpt-image-2.5", res: "1K" },
    { host: "grsai", model: "gpt-image-2.5-sunburst", res: "1K/2K/4K" },
    { host: "grsai", model: "gpt-image-2.5-flare", res: "1K/2K/4K" },
    { host: "grsai", model: "gpt-image-2", res: "1K" },
    { host: "grsai", model: "gpt-image-2-vip", res: "1K/2K/4K" },
    { host: "grsai", model: "nano-banana-pro", res: "1K/2K/4K" },
    { host: "grsai", model: "nano-banana-2", res: "1K/2K/4K" },
    { host: "grsai", model: "nano-banana-2-cl", res: "1K" },
    { host: "grsai", model: "nano-banana-pro-cl", res: "1K" },
    { host: "grsai", model: "nano-banana-2-2k-cl", res: "2K" },
    { host: "grsai", model: "nano-banana-2-4k-cl", res: "4K" },
    { host: "grsai", model: "nano-banana-pro-4k-vip", res: "4K" },
    { host: "grsai", model: "nano-banana-pro-vip", res: "1K/2K" },
  ];
  function findRes(base, model) {
    const h = hostFrom(base);
    const name = normName(model);
    let best = null;
    DEFAULT_RES.forEach((entry) => {
      if (entry.host && !h.includes(entry.host)) return;
      if (name !== normName(entry.model)) return;
      if (!best || entry.model.length > best.model.length) best = entry;
    });
    return best;
  }
  // 确认台图片模型下拉用：「（0.03元/次 · 1K）」。缺一少一项、全缺空串＝裸名，不猜。
  // 云雾分辨率是**逐分组**口径（__MS_YUNWU__.res）：只有显式选了分组、且云雾描述点名过该组才有值。
  function priceSpecLabel(base, model) {
    const p = findPrice(base, model);
    const openlux = /openlux/i.test(hostFrom(base));
    const r = openlux ? null : findRes(base, model);
    const res = openlux ? (YW ? YW.res(model, YW.readGroup()) : "") : (r ? r.res : "");
    const parts = [];
    if (p) parts.push(`${p.unit}${p.label || "元/次"}`);
    if (res) parts.push(res);
    return parts.length ? `（${parts.join(" · ")}）` : "";
  }

  // 某个 profile 的「中转」信息（名称 + 规范化 host），供确认台「图片 API」中转下拉展示。
  function profileTransit(profile) {
    const settings = readJson(SETTINGS_KEY, null);
    const vendor = settings?.state?.vendorConfigs?.[VENDOR_ID] || {};
    let base;
    if (profile.builtin) {
      base = normalizeBase(vendor.baseUrlOverride || profile.baseUrl || "") || normalizeBase(DEFAULT_BASE_URL);
    } else {
      base = normalizeBase(profile.baseUrl || "");
    }
    const host = (() => { try { return new URL(base).host; } catch (_) { return base; } })();
    return { id: profile.id, name: profile.name || profile.id, builtin: !!profile.builtin, base, host: host || "未填地址", label: (profile.builtin ? "云雾（内置）" : (profile.name || profile.id)) + (host ? ` · ${host}` : "") };
  }

  const GPT_RATIO_SIZES = {
    "1:1": { "1K": "1024x1024", "2K": "2048x2048", "4K": "2880x2880" },
    "16:9": { "1K": "1280x720", "2K": "2048x1152", "4K": "3840x2160" },
    "9:16": { "1K": "720x1280", "2K": "1152x2048", "4K": "2160x3840" },
    "4:3": { "1K": "1152x864", "2K": "2304x1728", "4K": "3264x2448" },
    "3:4": { "1K": "864x1152", "2K": "1728x2304", "4K": "2448x3264" },
    "3:2": { "1K": "1536x1024", "2K": "2048x1360", "4K": "3504x2336" },
    "2:3": { "1K": "1024x1536", "2K": "1360x2048", "4K": "2336x3504" },
    "5:4": { "1K": "1120x896", "2K": "2240x1792", "4K": "3200x2560" },
    "4:5": { "1K": "896x1120", "2K": "1792x2240", "4K": "2560x3200" },
    "21:9": { "1K": "1456x624", "2K": "2912x1248", "4K": "3840x1648" },
    "9:21": { "1K": "624x1456", "2K": "1248x2912", "4K": "1648x3840" },
    "1:3": { "2K": "688x2048", "4K": "1280x3840" },
    "3:1": { "2K": "2048x688", "4K": "3840x1280" },
    "2:1": { "1K": "1536x768", "2K": "3072x1536", "4K": "3840x1920" },
    "1:2": { "1K": "768x1536", "2K": "1536x3072", "4K": "1920x3840" },
  };
  const GPT_2_RATIO_SIZES = {
    "1:1": "1024x1024", "16:9": "1672x941", "9:16": "941x1672", "4:3": "1443x1090",
    "3:4": "1090x1443", "3:2": "1536x1024", "2:3": "1024x1536", "5:4": "1408x1120",
    "4:5": "1120x1408", "21:9": "1920x832", "9:21": "832x1920", "1:2": "896x1792", "2:1": "1792x896",
  };

  function isPremiumGpt(model) {
    return /gpt-image-2-vip|2\.5-flare|2\.5-sunburst/i.test(String(model || ""));
  }
  function normalizeRatio(value) {
    const text = String(value || "").trim();
    return /^(?:auto|\d+:\d+)$/i.test(text) ? text.toLowerCase() : "";
  }
  function ratioFromSize(size) {
    const text = String(size || "").trim();
    const ratio = normalizeRatio(text);
    if (ratio) return ratio;
    const m = /^(\d+)x(\d+)$/i.exec(text);
    if (!m) return "";
    const w = Number(m[1]); const h = Number(m[2]);
    if (!w || !h) return "";
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    const d = gcd(w, h);
    return `${w / d}:${h / d}`;
  }
  function imageSizeFromSize(size) {
    const text = String(size || "").trim();
    if (/^4k$/i.test(text)) return "4K";
    if (/^2k$/i.test(text)) return "2K";
    if (/^1k$/i.test(text)) return "1K";
    const m = /^(\d+)x(\d+)$/i.exec(text);
    if (!m) return "1K";
    const max = Math.max(Number(m[1]), Number(m[2]));
    if (max >= 3000) return "4K";
    if (max >= 1800) return "2K";
    return "1K";
  }
  function pixelSizeFromSize({ size, model, aspectRatio, imageSize }) {
    const text = String(size || "").trim();
    if (/^\d+x\d+$/i.test(text)) return text;
    const ratio = normalizeRatio(aspectRatio) || ratioFromSize(text);
    if (ratio === "auto") return "auto";
    const resolution = imageSize || imageSizeFromSize(text);
    if (isPremiumGpt(model)) {
      const sizes = GPT_RATIO_SIZES[ratio];
      return sizes?.[resolution] || sizes?.["1K"] || sizes?.["2K"] || sizes?.["4K"] || "1024x1024";
    }
    return GPT_2_RATIO_SIZES[ratio] || (ratio ? ratio : "1024x1024");
  }
  function qualityForModel(model, size, fallbackImageSize) {
    const resolution = fallbackImageSize || imageSizeFromSize(size);
    if (/gpt-image-2\.5-sunburst/i.test(model)) return resolution === "4K" ? "high" : resolution === "2K" ? "medium" : "low";
    if (/gpt-image-2\.5-flare/i.test(model)) return resolution === "1K" ? "low" : "medium";
    if (/gpt-image-2-vip/i.test(model)) return "medium";
    return "auto";
  }
  function buildGenerateBody({ model, prompt, size, aspectRatio, imageSize, urls }) {
    const family = familyOf(model);
    const images = Array.isArray(urls) ? urls : [];
    const ratio = normalizeRatio(aspectRatio) || ratioFromSize(size) || "auto";
    const resolution = imageSize || imageSizeFromSize(size);
    if (family === "banana") {
      return { model, prompt: prompt || " ", images, aspectRatio: ratio, imageSize: resolution, replyType: "async" };
    }
    return {
      model, prompt: prompt || " ", images,
      aspectRatio: pixelSizeFromSize({ size, model, aspectRatio: ratio, imageSize: resolution }),
      quality: qualityForModel(model, size, resolution),
      replyType: "async",
    };
  }

  function extractUrls(payload) {
    const urls = [];
    const push = (value) => {
      if (typeof value === "string" && value.trim()) urls.push(value.trim());
      else if (value && typeof value === "object") {
        const url = value.url || value.image_url || value.file_url;
        if (typeof url === "string" && url.trim()) urls.push(url.trim());
      }
    };
    const data = payload?.data ?? payload;
    if (Array.isArray(data)) data.forEach(push);
    else if (data && typeof data === "object") {
      push(data);
      ["url", "image_url", "file_url"].forEach((k) => push(data?.[k]));
      if (Array.isArray(data.urls)) data.urls.forEach(push);
      if (Array.isArray(data.images)) data.images.forEach(push);
      if (Array.isArray(data.results)) data.results.forEach(push);
    }
    return [...new Set(urls)];
  }
  function taskIdOf(payload) {
    const data = payload?.data ?? payload;
    if (typeof data?.id === "string") return data.id;
    if (typeof payload?.id === "string") return payload.id;
    return "";
  }

  async function readResponsePayload(response) {
    const text = await response.text();
    if (!text.trim()) return { payload: null, text: "" };
    try {
      return { payload: JSON.parse(text), text };
    } catch (_) {
      return { payload: null, text };
    }
  }
  /* ===== 参考图 → 上游 base64：先压成 jpeg dataURL 再塞进 images 数组（对齐画布 gv/cv：大图直接发会把 body 撑爆） ===== */
  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onerror = () => reject(new Error("参考图读取失败"));
      r.onload = () => resolve(String(r.result));
      r.readAsDataURL(blob);
    });
  }
  // dataURL → Blob（原生 edits 的 multipart 要 File，不能直接塞 dataURL）
  function dataUrlToBlob(dataUrl) {
    const m = /^data:([^;,]+);base64,(.*)$/i.exec(String(dataUrl || ""));
    if (!m) return new Blob([], { type: "image/jpeg" });
    const bin = atob(m[2].replace(/\s+/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: m[1] });
  }
  async function refToDataUrl(src, i) {
    const blob = src instanceof Blob ? src : src && src.blob instanceof Blob ? src.blob : null;
    if (blob) {
      const dataUrl = await blobToDataUrl(blob);
      try {
        const bitmap = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = () => reject(new Error("解码失败"));
          im.src = dataUrl;
        });
        const maxSide = 1536;
        const w = bitmap.naturalWidth || bitmap.width, h = bitmap.naturalHeight || bitmap.height;
        const scale = Math.min(1, maxSide / Math.max(w, h));
        const cv = document.createElement("canvas");
        cv.width = Math.max(1, Math.round(w * scale));
        cv.height = Math.max(1, Math.round(h * scale));
        const ctx = cv.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.drawImage(bitmap, 0, 0, cv.width, cv.height);
        return cv.toDataURL("image/jpeg", 0.82);
      } catch (_) {
        return dataUrl; // 压不动就原样发（webp 解码偶发失败等），别让参考图直接消失
      }
    }
    if (typeof src === "string" && src) return src; // 已是 dataURL/URL
    throw new Error(`第 ${i + 1} 张参考图无法读取`);
  }
  // 张数上限按后端分流（同 docs/story-video.md「必须按后端分流」）：gpt 系实测能吃更多，banana 少
  const REF_CAP_GPT = 6;
  const REF_CAP_BANANA = 4;
  function refCapFor(family) { return family === "gpt" ? REF_CAP_GPT : REF_CAP_BANANA; }

  function upstreamMessage(payload, text) {
    const error = payload?.error;
    const value =
      (error && typeof error === "object" ? error.message || error.type || JSON.stringify(error) : error) ||
      payload?.errorMessage || payload?.fail_reason || payload?.msg || payload?.message ||
      text || "上游未返回错误正文";
    const message = String(value).replace(/\s+/g, " ").trim();
    return message.length > 600 ? `${message.slice(0, 600)}…` : message;
  }
  function upstreamError(label, response, payload, text) {
    return new Error(`${label} HTTP ${response.status}: ${upstreamMessage(payload, text)}`);
  }

  /* ===== 传输层：直连被 CORS 拦时回退 /__textapi/proxy（与 story-gen 同通道） ===== */
  async function requestUpstream(url, init) {
    let directError = null;
    try {
      return await fetch(url, init);
    } catch (error) {
      directError = error;
    }
    const proxied = `${PROXY_PREFIX}proxy?url=${encodeURIComponent(url)}`;
    let response;
    try {
      response = await fetch(proxied, { ...init, mode: "same-origin" });
    } catch (proxyError) {
      throw new Error(`出图请求失败：${directError?.message || directError}；本机转发同样失败（${proxyError?.message || proxyError}），请确认 start.bat 已启动。`);
    }
    if (response.status === 404) {
      const text = await response.clone().text().catch(() => "");
      if (text.includes("接口不存在")) {
        throw new Error("本机 server.py 还是旧版本，未包含文本 API 转发接口，请重启 start.bat 后再试。");
      }
    }
    return response;
  }

  function withTimeout(fn, ms, signal) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    if (signal) signal.addEventListener("abort", () => controller.abort(), { once: true });
    return fn(controller.signal).finally(() => clearTimeout(timer));
  }

  /* ===== grsai：提交 → 轮询 ===== */
  async function pollGrsaiResult({ base, apiKey, taskId, signal }) {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error("已停止生成。");
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, POLL_INTERVAL_MS);
        if (signal) signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("已停止生成。")); }, { once: true });
      }).catch((e) => { throw e; });
      const response = await requestUpstream(
        `${base}${RESULT_ENDPOINT}?id=${encodeURIComponent(taskId)}`,
        { method: "GET", headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` }, signal },
      );
      const { payload, text } = await readResponsePayload(response);
      if (!response.ok) throw upstreamError("Grsai 查询结果", response, payload, text);
      if (payload?.error) throw new Error(`Grsai 查询结果: ${upstreamMessage(payload, text)}`);
      if (typeof payload?.code === "number" && payload.code !== 0) {
        throw new Error(`Grsai 查询结果 code ${payload.code}: ${upstreamMessage(payload, text)}`);
      }
      const result = payload?.data ?? payload;
      const found = extractUrls(result);
      if (found.length) return found;
      const status = String(result?.status || "").toLowerCase();
      if (["failed", "failure", "error", "violation", "cancelled", "canceled"].includes(status)) {
        throw new Error(`Grsai 生成失败: ${upstreamMessage(payload, text)}`);
      }
    }
    throw new Error(`Grsai 生成超时，任务 ID：${taskId}`);
  }

  async function submitGrsai({ base, apiKey, model, prompt, size, aspectRatio, imageSize, urls, signal }) {
    const body = buildGenerateBody({ model, prompt, size, aspectRatio, imageSize, urls });
    const response = await withTimeout(
      (sig) =>
        requestUpstream(`${base}${GENERATE_ENDPOINT}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body),
          signal: sig,
        }),
      90 * 1000,
      signal,
    );
    const { payload, text } = await readResponsePayload(response);
    if (!response.ok) throw upstreamError("Grsai 生成", response, payload, text);
    if (payload?.error) throw new Error(`Grsai 生成: ${upstreamMessage(payload, text)}`);
    if (typeof payload?.code === "number" && payload.code !== 0) {
      throw new Error(`Grsai 生成 code ${payload.code}: ${upstreamMessage(payload, text)}`);
    }
    const result = payload?.data ?? payload;
    const found = extractUrls(result);
    if (found.length) return found;
    const taskId = taskIdOf(payload);
    if (!taskId) throw new Error(`Grsai 未返回图片地址或任务 ID：${upstreamMessage(payload, text)}`);
    return pollGrsaiResult({ base, apiKey, taskId, signal });
  }

  /* ===== 云雾/openlux 原生：banana→:generateContent，gpt→/v1/images/generations（有参考图走 edits） ===== */
  async function submitNative({ base, apiKey, model, prompt, aspectRatio, imageSize, refs, signal }) {
    const family = familyOf(model);
    const refUrls = Array.isArray(refs) ? refs.filter(Boolean) : [];
    const hasRefs = refUrls.length > 0;
    let url, body, multipart = false;
    if (family === "gpt") {
      const size = pixelSizeFromSize({ size: "", model, aspectRatio: aspectRatio || "16:9", imageSize: imageSize || "2K" });
      if (hasRefs) {
        // 对齐画布原生 edits：multipart + 字段 image（可重复）→ /v1/images/edits
        url = `${base}/v1/images/edits`;
        const fd = new FormData();
        fd.append("model", model);
        fd.append("prompt", prompt || " ");
        fd.append("n", "1");
        fd.append("size", size);
        fd.append("quality", qualityForModel(model, "", imageSize || "2K"));
        refUrls.forEach((d, i) => { const b = dataUrlToBlob(d); fd.append("image", new File([b], `reference-${i + 1}.jpg`, { type: b.type || "image/jpeg" })); });
        body = fd;
        multipart = true;
      } else {
        url = `${base}/v1/images/generations`;
        body = JSON.stringify({ model, prompt: prompt || " ", size });
      }
    } else {
      url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const parts = [{ text: prompt || " " }];
      refUrls.forEach((d) => {
        const m = /^data:([^;,]+);base64,(.*)$/i.exec(d);
        if (m) parts.push({ inlineData: { mimeType: m[1], data: m[2].replace(/\s+/g, "") } });
      });
      body = JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: { imageConfig: { aspectRatio: aspectRatio || "16:9", imageSize: (imageSize || "2K").toUpperCase() } },
      });
    }
    const headers = multipart
      ? { Accept: "application/json", Authorization: `Bearer ${apiKey}` } // FormData 交给浏览器带 boundary
      : { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${apiKey}` };
    const response = await withTimeout(
      (sig) =>
        requestUpstream(url, {
          method: "POST",
          headers,
          body,
          signal: sig,
        }),
      90 * 1000,
      signal,
    );
    const { payload, text } = await readResponsePayload(response);
    if (!response.ok) throw upstreamError("出图", response, payload, text);
    const found = extractUrls(payload);
    if (found.length) return found;
    const inline = extractNativeImages(payload);
    if (inline.length) return inline;
    throw new Error(`出图未返回图片地址：${upstreamMessage(payload, text)}`);
  }
  // 原生端点常把 base64 放在 candidates[].content.parts[].inlineData.data（gemini）或 data[].b64_json（openai）。
  function extractNativeImages(payload) {
    const out = [];
    const parts = payload?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      parts.forEach((p) => {
        const d = p?.inlineData?.data || p?.inline_data?.data || p?.text;
        if (d && typeof d === "string" && !/^https?:/i.test(d)) out.push(`data:image/png;base64,${d.replace(/\s+/g, "")}`);
      });
    }
    (Array.isArray(payload?.data) ? payload.data : []).forEach((item) => {
      const b64 = item?.b64_json;
      if (b64) out.push(`data:image/png;base64,${String(b64).replace(/\s+/g, "")}`);
    });
    return out;
  }

  /* ===== 对外：出图，返回 { dataUrl } 或 { url }。profileId/model 缺省=画布当前启用中转+自动模型。 ===== */
  async function generateImage({ prompt, size, aspectRatio, imageSize, model, profileId, refs, signal } = {}) {
    const active = activeImageProfile();
    const cfg = resolveImageConfig(profileId || (active ? active.id : ""), model || "");
    if (!cfg.ready || !cfg.model) {
      throw new Error(`图片 API 未就绪（缺少：${cfg.missing.join("、")}）。请先到「设置 · API设置」补全图片 API 配置。`);
    }
    const isGrsai = /grsai/i.test(cfg.base);
    const family = familyOf(cfg.model);
    // 参考图压成 base64 并按后端限张（gpt/banana 分流）。无参考图时 urls 空，行为与旧版一致。
    const rawRefs = Array.isArray(refs) ? refs.filter(Boolean).slice(0, refCapFor(family)) : [];
    const refUrls = await Promise.all(rawRefs.map((r, i) => refToDataUrl(r, i)));
    let urls;
    if (isGrsai) {
      urls = await submitGrsai({ base: cfg.base, apiKey: cfg.key, model: cfg.model, prompt, size, aspectRatio, imageSize, urls: refUrls, signal });
    } else {
      urls = await submitNative({ base: cfg.base, apiKey: cfg.key, model: cfg.model, prompt, aspectRatio, imageSize, refs: refUrls, signal });
    }
    const result = urls[0] || "";
    if (!result) throw new Error("出图未返回图片地址。");
    if (/^data:image\//i.test(result)) return { dataUrl: result };
    return { url: result };
  }

  // 出图结果 → 可写盘的 Blob。{blob} 直传；{dataUrl} 直接解码；远程 {url} 走 fetch（跨域被拦时走 proxy 取 body）。
  async function resultToBlob(result, signal) {
    if (result?.blob) return result.blob;
    if (result?.dataUrl) {
      const binary = result.dataUrl.split(",")[1];
      const mime = (result.dataUrl.match(/^data:([^;,]+)/) || [])[1] || "image/png";
      return new Blob([Uint8Array.from(atob(binary), (c) => c.charCodeAt(0))], { type: mime });
    }
    if (result?.url) {
      const response = await requestUpstream(result.url, { method: "GET", signal });
      if (!response.ok) throw new Error(`下载图片失败 HTTP ${response.status}`);
      const blob = await response.blob();
      if (blob.size === 0) throw new Error("下载到的图片为空。");
      return blob;
    }
    throw new Error("没有可保存的图片结果。");
  }

  /* ===== ComfyUI 后端：读画布同款配置 + 工作流，提示词注入 + 提交/轮询/取图 ===== */

  function normalizeComfyUrl(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    const withScheme = /^https?:\/\//i.test(text) ? text : `http://${text}`;
    try {
      const url = new URL(withScheme);
      return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
    } catch (_) {
      return withScheme.replace(/\/+$/, "");
    }
  }

  // 画布 ComfyUI 设置 v3：{ activeId, poolIds[], profiles[{id,kind,name,baseUrl,apiKey,selectedWorkflows}] }。
  // 解析口径唯一在 comfy-pool.js（与画布/设置页同函数，v2 自动迁移）；漏挂脚本才退本文件旧算法。
  function readComfyState() {
    if (POOL()) return POOL().readComfyState();
    const stored = readJson(COMFY_KEY, null);
    if (stored && Array.isArray(stored.profiles)) return stored;
    return { activeId: "local", profiles: [
      { id: "local", name: "本地 ComfyUI", baseUrl: "http://127.0.0.1:8188", apiKey: "" },
      { id: "cloud", name: "云端 ComfyUI", baseUrl: "", apiKey: "" },
    ] };
  }

  // 当前配置 profile + 它已勾选的工作流（与画布 checkedPathsOf 同口径：不按条目地址过滤）。
  // 勾选清单仍挂在 active 卡上；提交给哪台由任务池决定（generateImageComfy 内 POOL().pickTarget），互不冲突。
  function comfyConfig() {
    const cs = readComfyState();
    const profile = POOL() ? POOL().activeProfile(cs) : (cs.profiles.find((p) => p && p.id === cs.activeId) || cs.profiles[0] || null);
    if (!profile || !profile.baseUrl || !normalizeComfyUrl(profile.baseUrl)) {
      return { ready: false, missing: ["ComfyUI 服务地址", "请先到「设置 · ComfyUI 设置」填好并启用一个 ComfyUI"] };
    }
    const url = normalizeComfyUrl(profile.baseUrl);
    const list = Array.isArray(profile.selectedWorkflows) ? profile.selectedWorkflows : [];
    const paths = list
      .filter((item) => !item || typeof item !== "object" || item.enabled !== false) // 勾选但未启用的不进候选
      .map((item) => (typeof item === "string" ? item : item && item.path))
      .filter(Boolean);
    if (!paths.length && profile.selectedWorkflow && typeof profile.selectedWorkflow.path === "string") {
      paths.push(profile.selectedWorkflow.path);
    }
    const missing = [];
    if (!paths.length) missing.push("没有已勾选的 ComfyUI 工作流，请到画布 ComfyUI 节点或「ComfyUI 设置」勾选");
    const pool = POOL() ? POOL().poolMembers(cs) : [];
    return { ready: missing.length === 0, profile, base: url, key: profile.apiKey || "", workflows: paths, missing, pool, poolSize: pool.length };
  }

  function comfyHeaders(profile) {
    const headers = {};
    if (profile && profile.apiKey && profile.apiKey.trim()) headers["X-MS-Comfy-Key"] = profile.apiKey.trim();
    return headers;
  }

  // 某 ComfyUI 在「设置」里勾选的工作流清单（`selectedWorkflows`，条目带 name）；
  // 只列勾选的（勾选本就挂在单个 profile 上，改地址不清勾，不再按条目 baseUrl 过滤）。
  // 确认台 ComfyUI 下拉用它，不拉全量。
  function comfyCheckedWorkflows(profile) {
    const list = Array.isArray(profile?.selectedWorkflows) ? profile.selectedWorkflows : [];
    return list
      .filter((item) => !item || typeof item !== "object" || item.enabled !== false)
      .map((item) => {
        const path = (typeof item === "string" ? item : item && item.path) || "";
        if (!path) return null;
        const name = (item && typeof item === "object" && item.name) ? item.name : path.split("/").filter(Boolean).pop() || path;
        return { path, name };
      })
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }

  // 「勾选的」ComfyUI 工作流里，哪些是**生图/图像编辑**的：逐个读+转 API 格式，按末端节点分类。
  // 保留＝有图片输出末端（SaveImage/PreviewImage 或类名同含图片格式词+save/preview/show/display——
  // DT_SaveJPG 这类第三方存图节点不含 image 字面，只认 image 会整批漏掉）
  // 且没有视频合成末端（有视频末端＝视频流，哪怕中间挂了 PreviewImage 也不算）。
  // 读不到/转换失败的工作流保留（判不出≠不是出图；误删比多显更伤——下拉「展示不全」就是这么来的）。
  // 先拿在线清单对账剔掉 ComfyUI 已删文件（勾选清单存本地不随删，原文还可能缓存命中，读不报错照样留名单）；
  // 清单拉不到（断网）＝跳过对账全保留，不误删。
  async function comfyImageWorkflows(profile) {
    const helper = COMFY_HELPER();
    if (!helper) return [];
    const base = normalizeComfyUrl(profile.baseUrl);
    const checked = comfyCheckedWorkflows(profile);
    const IMAGE_SINK_RE = /^(SaveImage|PreviewImage)$/i;
    const IMAGE_NAME_RE = /jpe?g|png|webp|bmp|image|img/i;
    const SINK_VERB_RE = /save|preview|show|display|export/i;
    const VIDEO_SINK_RE = /^(VHS_VideoCombine|SaveVideo|CreateVideo|VideoCombine|EasyVideoSave|SaveAnimatedWEBP|SaveAnimatedPNG|SaveVideoWebM)$/i;
    const VIDEO_NAME_RE = /video|webm|mp4|gif|frame/i;
    let livePaths = null;
    try { livePaths = new Set((await comfyWorkflowList(profile)).map((w) => w.path)); }
    catch (_) { livePaths = null; }
    const out = [];
    for (const wf of checked) {
      // 对账放在读之前：删掉的文件原文可能还停在 wfRawCache，读不报错照样留名单
      if (livePaths && !livePaths.has(wf.path)) continue;
      let prompt = null;
      try { prompt = await comfyReadWorkflow(base, profile.apiKey, wf.path); }
      catch (_) { out.push(wf); continue; } // 断网/读败：判不出＝别误删，保留
      const classTypes = Object.values(prompt || {}).map((n) => String(n?.class_type || ""));
      const hasImage = classTypes.some((c) => IMAGE_SINK_RE.test(c) || (IMAGE_NAME_RE.test(c) && SINK_VERB_RE.test(c)));
      const hasVideo = classTypes.some((c) => VIDEO_SINK_RE.test(c) || (VIDEO_NAME_RE.test(c) && SINK_VERB_RE.test(c)));
      if (hasImage && !hasVideo) out.push(wf);
    }
    return out;
  }

  // 「勾选的」ComfyUI 工作流里，哪些是**出音频**的（音色库 TTS 后端）：判据对称 comfyImageWorkflows——
  // 有音频输出末端（SaveAudio 族，或类名同含音频格式词+save/preview/show/display/export）
  // 且没有视频合成末端（口型/驱动流哪怕中间出音频也不算）。不剔图片末端：TTS 流常带 PreviewImage 波形图。
  // 读不到/转换失败保留（宁多显勿误删），先与在线清单对账剔已删文件，同 image 版。
  async function comfyAudioWorkflows(profile) {
    const helper = COMFY_HELPER();
    if (!helper) return [];
    const base = normalizeComfyUrl(profile.baseUrl);
    const checked = comfyCheckedWorkflows(profile);
    const AUDIO_SINK_RE = /^(SaveAudio|SaveAudioFLAC|SaveAudioOPUS|SaveAudioUI|PreviewAudio|ShowAudio)$/i;
    const AUDIO_NAME_RE = /(audio|mp3|wav|flac|ogg|opus)/i;
    const SINK_VERB_RE = /save|preview|show|display|export/i;
    const VIDEO_SINK_RE = /^(VHS_VideoCombine|SaveVideo|CreateVideo|VideoCombine|EasyVideoSave|SaveAnimatedWEBP|SaveAnimatedPNG|SaveVideoWebM)$/i;
    const VIDEO_NAME_RE = /video|webm|mp4|gif|frame/i;
    let livePaths = null;
    try { livePaths = new Set((await comfyWorkflowList(profile)).map((w) => w.path)); }
    catch (_) { livePaths = null; }
    const out = [];
    for (const wf of checked) {
      if (livePaths && !livePaths.has(wf.path)) continue;
      let prompt = null;
      try { prompt = await comfyReadWorkflow(base, profile.apiKey, wf.path); }
      catch (_) { out.push(wf); continue; }
      const classTypes = Object.values(prompt || {}).map((n) => String(n?.class_type || ""));
      const hasAudio = classTypes.some((c) => AUDIO_SINK_RE.test(c) || (AUDIO_NAME_RE.test(c) && SINK_VERB_RE.test(c)));
      const hasVideo = classTypes.some((c) => VIDEO_SINK_RE.test(c) || (VIDEO_NAME_RE.test(c) && SINK_VERB_RE.test(c)));
      if (hasAudio && !hasVideo) out.push(wf);
    }
    return out;
  }

  // 拉某 ComfyUI 上已存工作流清单（画布 loadWorkflowList 同端点），供下拉选。
  async function comfyWorkflowList(profile) {
    const base = normalizeComfyUrl(profile.baseUrl);
    if (!base) return [];
    const response = await fetch(
      `${COMFY_PROXY}userdata?dir=workflows&recurse=true&split=false&full_info=true&base=${encodeURIComponent(base)}`,
      { method: "GET", cache: "no-store", headers: comfyHeaders(profile) },
    );
    const text = await response.text();
    let payload = null;
    try { payload = JSON.parse(text); } catch (_) { payload = null; }
    if (!response.ok) throw new Error(payload?.error || `HTTP ${response.status}`);
    if (!Array.isArray(payload)) throw new Error("工作流列表格式无法识别");
    return payload
      .filter((item) => item && typeof item.path === "string" && item.path.trim())
      .map((item) => { const path = item.path.trim(); return { path, name: path.split("/").filter(Boolean).pop() || path }; })
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }

  // 读工作流原文（画布同款 userdata 端点），带缓存（key=base::path，仿画布 ensureWorkflowRaw）。
  // 原文含 .groups（分组开关要），convert 后才丢，故单独缓存原文。force=true 绕缓存（工作流文件可能已改）。
  const wfRawCache = new Map(); // `${base}::${path}` -> payload
  async function comfyWorkflowRaw(base, apiKey, path, force) {
    const cacheKey = `${base}::${path}`;
    if (!force && wfRawCache.has(cacheKey)) return wfRawCache.get(cacheKey);
    const response = await fetch(
      `${COMFY_PROXY}api/userdata/${encodeURIComponent(`workflows/${path}`)}?base=${encodeURIComponent(base)}`,
      { method: "GET", cache: "no-store", headers: comfyHeaders({ apiKey }) },
    );
    const text = await response.text();
    let payload = null;
    try { payload = JSON.parse(text); } catch (_) { payload = null; }
    if (!response.ok) {
      // 404＝这台机器上没有该文件（勾选挂在「当前配置」卡上，自动分配可能派到别台）：
      // 打标交选机层换机/回落，别只甩 HTTP 404。
      const error = new Error(response.status === 404
        ? `这台 ComfyUI 上没有该工作流文件（HTTP 404）：${path}`
        : `读取工作流失败 HTTP ${response.status}`);
      error.workflowMissing = response.status === 404;
      throw error;
    }
    const helper = COMFY_HELPER();
    if (!payload || (!Array.isArray(payload.nodes) && !helper.isApiFormat(payload))) {
      throw new Error("这个文件不是可执行的 ComfyUI 工作流（既无 nodes 数组，也不是 API 格式）。");
    }
    wfRawCache.set(cacheKey, payload);
    return payload;
  }

  // 读工作流 → 转 API 格式。options={offGroups,types,force}：offGroups 关组、types 启用前端节点过滤、force 绕原文缓存。
  async function comfyReadWorkflow(base, apiKey, path, options = {}) {
    const payload = await comfyWorkflowRaw(base, apiKey, path, options.force);
    return COMFY_HELPER().convert(payload, { offGroups: options.offGroups || [], types: options.types || null });
  }

  // 列工作流分组标题 + 按文件旁路态播种的 offGroups（分组开关 UI 与生成前播种共用）。
  // API 格式文件无 groups（convert 对 API 格式早返回、分组无效）→ groups/seed 都空，UI 隐藏胶囊行。
  async function comfyWorkflowGroups(workflowPath) {
    const cfg = comfyConfig();
    if (!cfg.ready) throw new Error(`ComfyUI 未就绪（缺：${cfg.missing.join("、")}）。`);
    if (!workflowPath) throw new Error("没选工作流。");
    const helper = COMFY_HELPER();
    const raw = await comfyWorkflowRaw(cfg.base, cfg.key, workflowPath);
    if (helper.isApiFormat(raw)) return { groups: [], seed: [] };
    const groups = (Array.isArray(raw.groups) ? raw.groups : [])
      .map((g) => String(g?.title || "").trim()).filter(Boolean);
    const uniq = [...new Set(groups)];
    const seed = Array.isArray(helper.seedOffGroups?.(raw)) ? helper.seedOffGroups(raw) : [];
    return { groups: uniq, seed };
  }

  /* ---- 参考图注入 + 「以连线为准」清理（照画布 comfy-node-patch 的纯逻辑子集，story 本地一份） ---- */
  // 媒体加载节点表（class_type -> {kind, field}）：抄画布 MEDIA_LOADERS（comfy-node-patch.js:1107）。
  const WF_MEDIA_LOADERS = {
    LoadImage: { kind: "image", field: "image" },
    LoadImageGoohai: { kind: "image", field: "image" },
    // WhatDreamsCost MultiImageLoader（SCAIL2 动作迁移的参考图入口）：一个节点吃多张，
    // image_paths 是换行分隔的文件名列表（节点内部按 \n split 再逐个解析相对 input 目录）。
    MultiImageLoader: { kind: "image", field: "image_paths", lines: true },
    LoadAudio: { kind: "audio", field: "audio" },
    VHS_LoadVideo: { kind: "video", field: "video" },
    LoadVideo: { kind: "video", field: "file" },
  };
  const WF_DT_BUNDLE_CLASS = "DT_MediaLoader";
  const WF_DT_MAX = { image: 9, audio: 3, video: 3 };
  const WF_DT_KEY = { image: "images", audio: "audios", video: "videos" };
  const WF_MEDIA_BUNDLE_RE = /mediabundle|DT_LoadImagePlus|DT_BatchImageLoader|DT_Subfolder/i;
  // 专用文本模板节点类（烧死的 FIFA/示例那种），清空它们；绝不含 CLIPTextEncode（抄画布 TEMPLATE_TEXT_CLASS_RE）。
  const WF_TEMPLATE_TEXT_RE = /^(CR Text( Multiline)?|PrimitiveStringMultiline|StringLiteralEvalPrimitive|Comfy__StringPrimitive|TextMultiline|StringFunction)$/i;

  // media_state 可能是字符串 JSON 或对象，统一解析成 {image:[文件名], audio:[...], video:[...]}（抄画布 parseMediaState:1130）。
  function parseMediaState(value) {
    let obj = value;
    if (typeof value === "string") { try { obj = value.trim() ? JSON.parse(value) : {}; } catch (_) { obj = {}; } }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) obj = {};
    const out = {};
    for (const kind of ["image", "audio", "video"]) {
      const arr = Array.isArray(obj[WF_DT_KEY[kind]]) ? obj[WF_DT_KEY[kind]] : [];
      out[kind] = arr.map((e) => (typeof e === "string" ? e : (e && typeof e === "object" && typeof e.filename === "string" ? e.filename : ""))).filter(Boolean);
    }
    return out;
  }
  // 把某 kind 的文件名列表写回 media_state（其余 kind 原样保留），服务端格式 {filename:...}（抄画布 writeMediaState:1142）。
  function writeMediaState(node, kind, filenames) {
    if (!node.inputs || typeof node.inputs !== "object") node.inputs = {};
    const st = parseMediaState(node.inputs.media_state);
    st[kind] = filenames;
    node.inputs.media_state = JSON.stringify({
      images: st.image.map((f) => ({ filename: f })),
      audios: st.audio.map((f) => ({ filename: f })),
      videos: st.video.map((f) => ({ filename: f })),
    });
  }
  function refName(ref) { return ref.subfolder ? `${ref.subfolder}/${ref.name}` : ref.name; }

  // 该 class_type 的某输入槽是否必填（抄画布 slotIsRequired:1253）——喂必填槽的多余加载节点不能删。
  function slotIsRequired(types, classType, slotKey) {
    const req = types?.[classType]?.input?.required;
    if (!req) return false;
    if (Array.isArray(req)) return req.some((p) => Array.isArray(p) && p[0] === slotKey);
    return Object.prototype.hasOwnProperty.call(req, slotKey);
  }

  // 删超出 keepCount 的某 kind 加载节点（保留前 keepCount 个；喂必填槽的保留；types 取不到则整体不删，比画布安全）。
  // 删后清掉指向被删节点的悬空 [id,slot] 引用（ref_image_N / ref_audio_N 都靠这步一起收干净）。
  // story 不移植画布 autogrow 配平（不会凭空造多于上传数的槽）。
  function dropExtraLoaders(promptObj, kind, keepCount, types) {
    if (!types) return; // object_info 不可用：宁可保留脏加载节点，也不盲删（可能删掉必填首帧）
    const ids = Object.entries(promptObj || {})
      .filter(([, node]) => node && WF_MEDIA_LOADERS[node.class_type] && WF_MEDIA_LOADERS[node.class_type].kind === kind)
      // 行列表节点（MultiImageLoader 吃多张）排前，keepCount 截断时优先保留它
      .sort((a, b) => (WF_MEDIA_LOADERS[b[1].class_type].lines ? 1 : 0) - (WF_MEDIA_LOADERS[a[1].class_type].lines ? 1 : 0))
      .map(([id]) => id);
    const feedsRequired = (id) => {
      for (const [cid, node] of Object.entries(promptObj)) {
        if (cid === id) continue;
        for (const [key, value] of Object.entries(node.inputs || {})) {
          if (Array.isArray(value) && String(value[0]) === id && slotIsRequired(types, node.class_type, key)) return true;
        }
      }
      return false;
    };
    const removed = [];
    for (const id of ids.slice(Math.max(0, keepCount))) {
      if (feedsRequired(id)) continue;
      delete promptObj[id]; removed.push(id);
    }
    if (removed.length) {
      const rm = new Set(removed);
      for (const node of Object.values(promptObj)) {
        for (const [key, value] of Object.entries(node.inputs || {})) {
          if (Array.isArray(value) && rm.has(String(value[0]))) delete node.inputs[key];
        }
      }
    }
  }

  // 「以连线为准」：清空专用文本节点里烧死的模板（非系统/角色槽），别让它干扰本次生成（抄画布 :2615-2626）。
  function clearBakedTemplates(promptObj) {
    const helper = COMFY_HELPER();
    const feedsTo = buildComfyFeedsTo(promptObj);
    const isSystemKey = (k) => /(^|_)(system|role|instruction|persona)(_|$)/i.test(String(k || ""));
    const isSystemField = (field) => isSystemKey(field.key) || (feedsTo[field.nodeId] || []).some(isSystemKey);
    const edits = {};
    for (const field of helper.editableFields(promptObj)) {
      if (typeof field.value !== "string" || !field.value) continue;
      if (!WF_TEMPLATE_TEXT_RE.test(field.classType)) continue;
      if (isSystemField(field)) continue;
      if (!edits[field.nodeId]) edits[field.nodeId] = {};
      edits[field.nodeId][field.key] = "";
    }
    if (Object.keys(edits).length) helper.applyEdits(promptObj, edits);
  }

  // DT_MediaLoader 的 media_state 注入：replace=true 整组覆写为该 kind 上传件（连线为准）、
  // false 追加去重封顶（按原样）。media_state 若是连线来的（数组＝link）不覆写，免得拆线。
  // kind 默认 image（零回归）；音频上限走 WF_DT_MAX.audio=3，其余 kind 原样保留（writeMediaState 保证）。
  function applyDtMediaState(promptObj, uploaded, replace, kind = "image") {
    const node = Object.values(promptObj || {}).find((n) => String(n?.class_type || "") === WF_DT_BUNDLE_CLASS);
    if (!node?.inputs) return false;
    if (Array.isArray(node.inputs.media_state)) return false;
    const names = uploaded.map(refName);
    const cap = WF_DT_MAX[kind];
    if (replace) {
      writeMediaState(node, kind, names.slice(0, cap));
    } else {
      const merged = [...parseMediaState(node.inputs.media_state)[kind]];
      for (const nm of names) if (!merged.includes(nm) && merged.length < cap) merged.push(nm);
      writeMediaState(node, kind, merged);
    }
    return true;
  }

  // 把上传后的文件名写进工作流图片输入节点。opts={authoritative,types}：
  // LoadImage 类按序填多槽；authoritative 且加载节点多于上传数时删多余；
  // DT_MediaLoader 按 authoritative 覆写/追加；其余自带素材加载器放行不注入。
  // 混合流（LoadImage + 素材包并存）判据同画布 injectUpstreamMedia：普通槽吃前 primaryCount 张、
  // 剩余进素材包并覆写。旧版 loadNodes.length 即 return，素材包烧死的旧文件名不清 →
  // 提交必报「media_state - 素材文件不存在」。
  function applyRefImages(promptObj, uploaded, opts = {}) {
    const { authoritative = true, types = null } = opts;
    const imgNodes = Object.entries(promptObj || {}).filter(([, n]) => WF_MEDIA_LOADERS[n?.class_type]?.kind === "image");
    // 行列表节点（MultiImageLoader）：一个节点吃全部图（image_paths 按 \n 拼多行）。
    // 单文件节点沿用旧「一图一节点」；行节点先吃满，剩余进单文件节点/素材包。
    const lineNodes = imgNodes.filter(([, n]) => WF_MEDIA_LOADERS[n.class_type].lines);
    const loadNodes = imgNodes.filter(([, n]) => !WF_MEDIA_LOADERS[n.class_type].lines);
    let rest = uploaded;
    for (const [, node] of lineNodes) {
      if (!rest.length) break;
      const field = WF_MEDIA_LOADERS[node.class_type].field;
      const joined = rest.map(refName).join("\n");
      if (node.inputs && typeof node.inputs === "object") node.inputs[field] = joined;
      else node.inputs = { [field]: joined };
      rest = [];
    }
    const hasBundle = Object.values(promptObj || {}).some((n) => n?.class_type === WF_DT_BUNDLE_CLASS);
    const primaryCount = hasBundle ? Math.min(loadNodes.length, rest.length) : rest.length;
    for (let i = 0; i < primaryCount; i++) {
      const target = loadNodes[Math.min(i, loadNodes.length - 1)];
      if (!target) continue;
      const [, node] = target;
      const field = WF_MEDIA_LOADERS[node.class_type].field;
      if (node.inputs && typeof node.inputs === "object") node.inputs[field] = refName(rest[i]);
      else node.inputs = { [field]: refName(rest[i]) };
    }
    if (authoritative && loadNodes.length && rest.length < loadNodes.length) {
      dropExtraLoaders(promptObj, "image", rest.length + lineNodes.length, types);
    }
    const bundleWritten = hasBundle ? applyDtMediaState(promptObj, rest.slice(primaryCount), authoritative) : false;
    if (imgNodes.length || bundleWritten) return true;
    if (Object.values(promptObj || {}).some((n) => WF_MEDIA_BUNDLE_RE.test(String(n?.class_type || "")))) return true;
    return uploaded.length > 0;
  }

  // 工作流有没有图片参考入口——与 applyRefImages 三条命中路径同判据（LoadImage 族/DT 素材包/bundle 类）。
  // 上层「先探再传」用：applyRefImages 无槽时仍返 uploaded.length>0（探不出落空），传前必须用本函数把关。
  function hasImageInput(promptObj) {
    const nodes = Object.values(promptObj || {});
    if (nodes.some((n) => WF_MEDIA_LOADERS[n?.class_type]?.kind === "image")) return true;
    const dt = nodes.find((n) => String(n?.class_type || "") === WF_DT_BUNDLE_CLASS);
    if (dt?.inputs && !Array.isArray(dt.inputs.media_state)) return true;
    return nodes.some((n) => WF_MEDIA_BUNDLE_RE.test(String(n?.class_type || "")));
  }

  // 工作流有没有音频入口——与 applyRefAudios 的两条命中路径逐字同判据，抽出来给上层「先探再传」用：
  // 没有槽就不该白传几 MB 音频（上传成功却无处可写＝静默丢，用户口径改成只告警、照常出片）。
  function hasAudioInput(promptObj) {
    const nodes = Object.values(promptObj || {});
    if (nodes.some((n) => WF_MEDIA_LOADERS[n?.class_type]?.kind === "audio")) return true;
    const dt = nodes.find((n) => String(n?.class_type || "") === WF_DT_BUNDLE_CLASS);
    return !!(dt?.inputs && !Array.isArray(dt.inputs.media_state));
  }

  // 工作流有没有视频入口（动作迁移的驱动视频槽）——与 applyRefVideos 两条命中路径逐字同判据，
  // 同 hasAudioInput 的「先探再传」用途：驱动视频常达几十 MB，没槽就白传一次。
  function hasVideoInput(promptObj) {
    const nodes = Object.values(promptObj || {});
    if (nodes.some((n) => WF_MEDIA_LOADERS[n?.class_type]?.kind === "video")) return true;
    const dt = nodes.find((n) => String(n?.class_type || "") === WF_DT_BUNDLE_CLASS);
    return !!(dt?.inputs && !Array.isArray(dt.inputs.media_state));
  }

  // 参考音色注入（02 人物绑的音频 → 工作流音频槽），与 applyRefImages 同形但两处刻意不同：
  // ① 音频数 > 槽数时**不轮转复用**（把 A 的嗓子喂进 B 的嘴是语义错误，图片复用同一底图无害）——
  //    只填前 N 槽，返回未注入数供上层告警；② 混合/无 LoadAudio 时剩余（或全部）进 DT_MediaLoader 的 audios 段并覆写。
  // 返回 {ok, dropped}：ok=false＝没有任何音频输入节点（与 hasAudioInput 同判据）。上层只告警、不拦出片。
  function applyRefAudios(promptObj, uploaded, opts = {}) {
    const { authoritative = true, types = null } = opts;
    const loadNodes = Object.entries(promptObj || {}).filter(([, n]) => WF_MEDIA_LOADERS[n?.class_type]?.kind === "audio");
    const hasBundle = Object.values(promptObj || {}).some((n) => n?.class_type === WF_DT_BUNDLE_CLASS);
    const keep = Math.min(uploaded.length, loadNodes.length);
    uploaded.slice(0, keep).forEach((ref, i) => {
      const [, node] = loadNodes[i];
      const field = WF_MEDIA_LOADERS[node.class_type].field;
      if (node.inputs && typeof node.inputs === "object") node.inputs[field] = refName(ref);
      else node.inputs = { [field]: refName(ref) };
    });
    if (authoritative && loadNodes.length && uploaded.length < loadNodes.length) {
      dropExtraLoaders(promptObj, "audio", uploaded.length, types);
    }
    // 混合流：普通槽吃满后剩余进素材包；无剩余也要覆写（清素材包烧死的旧音频，同 applyRefImages）
    const bundleWritten = hasBundle ? applyDtMediaState(promptObj, uploaded.slice(keep), authoritative, "audio") : false;
    if (loadNodes.length || bundleWritten) {
      const cap = keep + (bundleWritten ? WF_DT_MAX.audio : 0);
      return { ok: true, dropped: Math.max(0, uploaded.length - cap) };
    }
    return { ok: false, dropped: 0 };
  }

  // 驱动视频注入（动作迁移的参考视频 → 工作流视频槽），与 applyRefAudios 同形：
  // 不轮转复用（把 A 的动作塞进第二个嘴是语义错误）、VHS_LoadVideo/LoadVideo 优先、否则走 DT_MediaLoader 的 videos 段。
  // 返回 {ok, dropped}：ok=false＝没有任何视频输入节点（与 hasVideoInput 同判据）。上层按主体处理：接不上就报错，不静默出片。
  function applyRefVideos(promptObj, uploaded, opts = {}) {
    const { authoritative = true, types = null } = opts;
    const loadNodes = Object.entries(promptObj || {}).filter(([, n]) => WF_MEDIA_LOADERS[n?.class_type]?.kind === "video");
    const hasBundle = Object.values(promptObj || {}).some((n) => n?.class_type === WF_DT_BUNDLE_CLASS);
    const keep = Math.min(uploaded.length, loadNodes.length);
    uploaded.slice(0, keep).forEach((ref, i) => {
      const [, node] = loadNodes[i];
      const field = WF_MEDIA_LOADERS[node.class_type].field;
      if (node.inputs && typeof node.inputs === "object") node.inputs[field] = refName(ref);
      else node.inputs = { [field]: refName(ref) };
    });
    if (authoritative && loadNodes.length && uploaded.length < loadNodes.length) {
      dropExtraLoaders(promptObj, "video", uploaded.length, types);
    }
    const bundleWritten = hasBundle ? applyDtMediaState(promptObj, uploaded.slice(keep), authoritative, "video") : false;
    if (loadNodes.length || bundleWritten) {
      const cap = keep + (bundleWritten ? WF_DT_MAX.video : 0);
      return { ok: true, dropped: Math.max(0, uploaded.length - cap) };
    }
    return { ok: false, dropped: 0 };
  }

  // 提示词注入：把文本写进工作流正确的正向提示词字段（照搬画布 POSITIVE_RE / 系统槽判定 / combo 判）。
  function injectPrompt(prompt, promptText) {
    const helper = COMFY_HELPER();
    const editable = helper.editableFields(prompt);
    const feedsTo = buildComfyFeedsTo(prompt);
    const POSITIVE_RE = /(^|[^a-z])(text|prompt|positive)|prompt$/i;
    const NEGATIVE_RE = /negative|nagative|bad|unwant/i;
    const SYSTEM_SLOT_RE = /(^|_)(system|role|instruction|persona)(_|$)/i;
    const TEXT_INPUT_CLASS_RE = /^(PrimitiveStringMultiline|PrimitiveString|StringLiteralEvalPrimitive|Comfy__StringPrimitive|TextMultiline|StringFunction)$/i;
    const isSystemKey = (k) => SYSTEM_SLOT_RE.test(String(k || ""));
    const isSystemField = (field) => {
      if (isSystemKey(field.key)) return true;
      return (feedsTo[field.nodeId] || []).some(isSystemKey);
    };
    const edits = {};
    let writable = 0;
    for (const field of editable) {
      if (typeof field.value !== "string") continue;
      if (NEGATIVE_RE.test(field.key)) continue;
      if (/expression/i.test(field.key)) continue;
      if (isSystemField(field)) continue;
      const isTextNode = TEXT_INPUT_CLASS_RE.test(field.classType);
      if (!isTextNode && !POSITIVE_RE.test(field.key)) continue;
      const kind = comfyPromptFieldKind(field);
      if (kind !== "free") continue;
      if (!edits[field.nodeId]) edits[field.nodeId] = {};
      edits[field.nodeId][field.key] = promptText;
      writable += 1;
    }
    if (!writable) {
      throw new Error("工作流里没有可写入的文本提示词字段（可能是下拉选项或只有系统槽），无法注入提示词。请换一个含正向提示词输入的工作流。");
    }
    return helper.applyEdits(prompt, edits);
  }

  // free/combo/skip 判定（画布 promptFieldKind 的纯逻辑版，无 object_info 时按启发式：非枚举即 free）。
  function comfyPromptFieldKind(field) {
    if (/^(image|audio|video|mask|seed|steps|width|height)$/i.test(field.key)) return "skip";
    // 无 object_info 定义时：启发式能命中的正向/文本自由字段按 free 放行（画布同款兜底）。
    return "free";
  }

  // 消费端槽位反推（画布 buildFeedsTo）：哪些文本字段喂的是系统/角色槽，别覆盖。
  function buildComfyFeedsTo(prompt) {
    const map = {};
    for (const node of Object.values(prompt || {})) {
      for (const [key, value] of Object.entries(node?.inputs || {})) {
        if (Array.isArray(value)) (map[String(value[0])] = map[String(value[0])] || []).push(key);
      }
    }
    return map;
  }

  /* ---- 工作流参数覆写（照画布 comfy-node-patch：object_info 归类控件 + 常用/全部 + ☆置顶） ---- */
  const WF_PARAM_LABELS = {
    steps: "步数", cfg: "CFG", cfg_scale: "CFG", guidance_scale: "CFG", true_cfg_scale: "CFG",
    seed: "种子", noise_seed: "种子", rand_seed: "种子", random_seed: "种子",
    control_after_generate: "生成后控制",
    denoise: "降噪", scheduler: "调度器", sampler_name: "采样器",
    width: "宽", height: "高", length: "时长/帧数", duration: "时长",
    fps: "帧率", frame_rate: "帧率", num_frames: "帧数", frame_count: "帧数",
    batch_size: "批量", shift: "shift",
    megapixels: "清晰度（百万像素）", multiple: "倍数", aspect_ratio: "画面比例",
    value: "value（秒）",
    // VHS_LoadVideo 系（卡面中文由 VHS 自带 i18n，面板须自己映射）
    frame_load_cap: "帧数读取上限", skip_first_frames: "跳过前 X 帧",
    select_every_nth: "抽帧间隔", force_rate: "强制帧率",
    custom_width: "自定义宽度", custom_height: "自定义高度",
  };
  const WF_SEED_RE = /^(noise_)?(rand|random)?_?seed$/i;
  // 种子键（含中文节点如 QwenImagePromptOptimizer 的「种子值」）：面板不配滑块（range 拖不动 0~42 亿），
  // 走裸数字框＋「随机」按钮；提交前由 randomizeSeeds 盖新值。
  const isSeedKey = (key) => WF_SEED_RE.test(String(key)) || /种子/.test(String(key));
  const WF_SECONDS_LABEL_RE = /秒/;
  const WF_SECONDS_DUR_RE = /^(duration|seconds|total_seconds)$/i;
  const WF_POSITIVE_RE = /(^|[^a-z])(text|prompt|positive)|prompt$/i;
  const WF_NEGATIVE_RE = /negative|nagative|bad|unwant/i;
  const WF_TEXT_NODE_RE = /^(PrimitiveStringMultiline|PrimitiveString|StringLiteralEvalPrimitive|Comfy__StringPrimitive|TextMultiline|StringFunction)$/i;

  // 危险参数硬上限（与画布 PARAM_CAPS 同口径，防误设把本机压垮）。
  function wfHardMax(key) {
    const k = String(key).toLowerCase();
    if (/batch/.test(k)) return 16;
    if (/steps/.test(k)) return 50;
    if (/cfg|guidance/.test(k)) return 10;
    if (k === "denoise") return 1;
    return null;
  }
  function capWfParam(key, value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return value;
    const max = wfHardMax(key);
    return max == null ? value : Math.min(value, max);
  }
  function capWfEdits(edits) {
    const out = {};
    for (const [nodeId, values] of Object.entries(edits || {})) {
      out[nodeId] = {};
      for (const [key, value] of Object.entries(values || {})) out[nodeId][key] = capWfParam(key, value);
    }
    return out;
  }
  // control_after_generate 不再屏蔽：convert 带出→面板当下拉（四模式中文值），提交前 randomizeSeeds 消费后删键。
  const WF_SKIP_KEY_RE = /^(image|audio|video|mask|input_dir|subfolder|type|filename|filename_prefix|prefix|channel)$/i;
  const CAG_KEY = "control_after_generate";
  const CAG_OPTS = ["固定", "递增", "递减", "随机化"]; // 中文值即提交值：randomizeSeeds 按中文匹配，未命中＝随机化

  // object_info（控件归类用）：按地址缓存 5 分钟，取不到退回启发式（全按裸值渲染）
  const wfObjInfoCache = new Map(); // base -> {types, at}
  async function comfyObjectInfo(base, key) {
    const hit = wfObjInfoCache.get(base);
    if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.types;
    let types = null;
    try {
      const resp = await fetch(`${COMFY_PROXY}object_info?base=${encodeURIComponent(base)}`, {
        method: "GET", cache: "no-store", headers: comfyHeaders({ apiKey: key }),
      });
      if (resp.ok) {
        const payload = JSON.parse(await resp.text());
        if (payload && typeof payload === "object") types = payload;
      }
    } catch (_) { /* 退回启发式 */ }
    wfObjInfoCache.set(base, { types, at: Date.now() });
    return types;
  }

  // object_info 的 required/optional 两种写法统一取 [类型, 选项]
  function wfFieldSpec(def, key) {
    for (const bag of [def?.input?.required, def?.input?.optional]) {
      if (!bag) continue;
      if (Array.isArray(bag)) {
        const pair = bag.find((item) => Array.isArray(item) && item[0] === key);
        if (pair) return pair[1];
      } else if (Array.isArray(bag[key])) {
        return bag[key];
      }
    }
    return null;
  }

  // 列某工作流可覆写的标量参数（排除连线/文件槽/提示词类字段，提示词走 injectPrompt 通道）。
  // 返回带控件元数据（kind/min/max/step/options），与画布参数面板同口径。
  async function comfyWorkflowFields(workflowPath, offGroups) {
    const helper = COMFY_HELPER();
    if (!helper) throw new Error("ComfyUI 工作流转换器未加载。");
    const cfg = comfyConfig();
    if (!cfg.ready) throw new Error(`ComfyUI 未就绪（缺：${cfg.missing.join("、")}）。`);
    if (!workflowPath) throw new Error("没选工作流。");
    const types = await comfyObjectInfo(cfg.base, cfg.key);
    // 带 offGroups：关掉的组内节点不进 prompt，其参数也就不出现在面板（与生成口径一致）。
    const prompt = await comfyReadWorkflow(cfg.base, cfg.key, workflowPath, { offGroups: offGroups || [], types });
    return helper.editableFields(prompt)
      .filter((f) => !WF_SKIP_KEY_RE.test(f.key))
      // 正向提示词/文本节点类字段不进参数面板（画布同款：提示词走注入通道，露出来会误导）
      .filter((f) => !(typeof f.value === "string" && !WF_NEGATIVE_RE.test(f.key)
        && (WF_POSITIVE_RE.test(f.key) || WF_TEXT_NODE_RE.test(f.classType))))
      .map((f) => {
        // 「生成后控制」是前端注入控件，object_info 不认（spec=null 会掉成 text）：强制下拉四项，
        // 文件里存的英文原值（randomize/increment…）映射成中文显示值；映射不到＝随机化。
        if (f.key === CAG_KEY) {
          const zh = { fixed: "固定", increment: "递增", decrement: "递减", randomize: "随机化" }[String(f.value).toLowerCase()] || "随机化";
          return { id: f.nodeId + ":" + f.key, nodeId: f.nodeId, key: f.key, classType: f.classType,
            type: "string", value: zh, label: "生成后控制", kind: "combo", seed: false, options: CAG_OPTS };
        }
        const spec = wfFieldSpec(types && types[f.classType] || null, f.key);
        const opts = Array.isArray(spec?.[0]) ? spec[0]
          : Array.isArray(spec?.[1]?.options) ? spec[1].options : null;
        const hasRange = spec && typeof spec[1] === "object" && spec[1] && (spec[1].min != null || spec[1].max != null);
        let kind = "number";
        if (opts) kind = "combo";
        else if (f.type === "number" && hasRange) kind = "range";
        else if (f.type === "boolean") kind = "bool";
        else if (f.type === "string") kind = "text";
        const hard = wfHardMax(f.key);
        const specMax = spec && spec[1] ? spec[1].max : undefined;
        const seed = f.type === "number" && isSeedKey(f.key);
        return {
          id: f.nodeId + ":" + f.key,
          nodeId: f.nodeId, key: f.key, classType: f.classType,
          type: f.type, value: capWfParam(f.key, f.value),
          label: WF_PARAM_LABELS[String(f.key).toLowerCase()] || f.key,
          kind: seed ? "number" : kind, seed,
          min: spec && spec[1] ? spec[1].min : undefined,
          max: hard == null ? specMax : (specMax == null ? hard : Math.min(specMax, hard)),
          step: spec && spec[1] ? spec[1].step : undefined,
          options: opts || undefined,
        };
      });
  }

  // 定位工作流的「秒数」字段（分镜时长注入用）：数值型且 key 命中 duration/seconds，或标签含「秒」。
  // 按工作流缓存，找不到返回 null（则该工作流不支持分镜时长联动，仍用面板值）。
  const wfSecondsCache = new Map(); // `${workflowPath}|${offGroups}` -> {field|null}
  async function comfySecondsField(workflowPath, offGroups) {
    const cacheKey = `${workflowPath}|${(offGroups || []).join(",")}`;
    const hit = wfSecondsCache.get(cacheKey);
    if (hit) return hit.field;
    let field = null;
    try {
      const fields = await comfyWorkflowFields(workflowPath, offGroups);
      field = fields.find((f) => (f.kind === "number" || f.kind === "range")
        && (WF_SECONDS_DUR_RE.test(f.key) || WF_SECONDS_LABEL_RE.test(f.label))) || null;
    } catch (_) { field = null; }
    wfSecondsCache.set(cacheKey, { field });
    return field;
  }

  // 选机 + 换机重试唯一入口（出图/出片/出音频共用，防四页各抄一份漂移）：
  // 仅「连不上」或「工作流文件不在该机」（勾选挂当前配置卡、派机却按池，可不同台）才换机，
  // 最多换一次；钉定忠实不换；工作流自身报错/超时不换（同镜像同盘必同错，重试＝重复出图）。
  // 文件缺失不冷却（该机别的流可能正常），连接失败才冷却。run(target) 负责整条链并自行 release 前返回。
  async function withComfyTarget(backend, run, { onNotice = () => {} } = {}) {
    const cfg = comfyConfig();
    const overrideId = backend === "auto" ? "" : String(backend || "");
    if (!POOL()) return run({ id: cfg.profile.id, name: cfg.profile.name, base: cfg.base, baseUrl: cfg.profile.baseUrl, apiKey: cfg.key });
    const tried = [];
    let firstError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let target;
      try {
        // 池内排除已试台后派空 → pickTarget 自动回落「当前配置」那台（含池外），正是 404 想要的落点
        target = await POOL().pickTarget({ overrideId, excludeIds: tried });
      } catch (error) {
        if (firstError) throw firstError; // 换机派不出：回抛原始错（404/不可达），比选机错更有指向
        throw new Error(error?.message || "没有可用的 ComfyUI，请检查「ComfyUI 设置」。");
      }
      tried.push(target.id);
      try {
        return await run(target);
      } catch (error) {
        const dead = POOL().looksUnreachable(error);
        const missing = POOL().looksMissingWorkflow(error);
        if (dead) POOL().markCooling(target.id);
        if (missing) error.message = `「${target.name}」${error.message}`; // 点名哪台缺文件
        const switchable = !overrideId && (dead || missing);
        if (!switchable || attempt >= 1) throw error;
        firstError = firstError || error;
        onNotice(dead
          ? `「${target.name}」连不上，正在换一台重试…`
          : `「${target.name}」上没有该工作流文件，正在换一台重试…`);
      } finally {
        POOL().release(target.id);
      }
    }
  }

  // 出图：读工作流 → 注入提示词 → 覆写用户参数 → /__comfy/prompt 提交 → /__comfy/history 轮询 → 取第一张输出图。
  // 结果经 /__comfy/view? 下载成 Blob（dataUrl 或 url，交给 resultToBlob 落盘，沿用保留历史）。
  // backend=""或"auto"＝任务池自动挑最闲的一台；传 profileId＝钉定。整条链（读盘/提交/轮询/取图）钉同一台。
  // refs:[{blob,name}]＝参考图（图片工坊多图参考）：钉机后逐张上传本机（upload→apply→submit 同 base，
  // 传 A 机在 B 机跑必「素材不存在」）。无图片槽的工作流传 refs＝报错引导换工作流（applyRefImages 无槽
  // 时静默返 true，探槽必须用 hasImageInput）。缺省 refs＝原行为零变化（story 02 确认台不受影响）。
  async function generateImageComfy({ prompt, workflowPath, model, signal, paramEdits, offGroups, authoritative = true, backend = "", refs = null, onNotice } = {}) {
    const helper = COMFY_HELPER();
    if (!helper) throw new Error("ComfyUI 工作流转换器未加载，请刷新页面（story 页需加载 comfy-workflow.js）。");
    if (!workflowPath) throw new Error("没有选中 ComfyUI 工作流，请先在画布 ComfyUI 设置里勾选一个。");
    const cfg = comfyConfig();
    if (!cfg.ready) throw new Error(`ComfyUI 未就绪（缺：${cfg.missing.join("、")}）。`);
    return withComfyTarget(backend, (target) => runImageComfy(target, {
      prompt, workflowPath, signal, paramEdits, offGroups, authoritative, refs,
    }), { onNotice });
  }

  async function runImageComfy(target, { prompt, workflowPath, signal, paramEdits, offGroups, authoritative, refs }) {
    const helper = COMFY_HELPER();
    const base = target.base;
    const key = target.apiKey || "";
    const headers = comfyHeaders({ apiKey: key });
    {
      const types = await comfyObjectInfo(base, key);
      const basePrompt = await comfyReadWorkflow(base, key, workflowPath, { offGroups: offGroups || [], types, force: true });
      if (authoritative) clearBakedTemplates(basePrompt); // 02 无参考图，authoritative 只清烧死文本模板
      let finalPrompt = injectPrompt(basePrompt, String(prompt || ""));
      if (paramEdits && Object.keys(paramEdits).length) {
        finalPrompt = helper.applyEdits(finalPrompt, capWfEdits(paramEdits));
      }

      // 参考图：先探槽（无槽别白传）→逐张上传到本机→注入文件名。全程同一 base（钉机）。
      if (refs && refs.length) {
        if (!hasImageInput(finalPrompt)) {
          throw new Error("这个工作流没有参考图输入节点（LoadImage），请换含参考图槽的工作流，或去掉参考图再生成。");
        }
        const uploaded = [];
        for (const ref of refs) {
          if (signal?.aborted) throw new Error("已停止生成。");
          const form = new FormData();
          form.append("image", ref.blob, ref.name || "ref.png");
          const upResp = await fetch(`${COMFY_PROXY}upload/image?base=${encodeURIComponent(base)}`, {
            method: "POST", headers, body: form, signal, mode: "same-origin",
          });
          const upText = await upResp.text();
          let up = null;
          try { up = JSON.parse(upText); } catch (_) { up = null; }
          if (!upResp.ok) throw new Error(`上传参考图失败 HTTP ${upResp.status}（${target.name || base}）`);
          if (!up?.name) throw new Error("ComfyUI 上传没返回文件名，无法注入参考图。");
          uploaded.push({ name: up.name, subfolder: up.subfolder || "", type: up.type || "input" });
        }
        applyRefImages(finalPrompt, uploaded, { authoritative, types });
      }

      helper.stampOutputPrefix(finalPrompt); // 盖唯一输出后缀：并行任务防撞名取串图（契约见 docs/story-image.md）
      helper.randomizeSeeds(finalPrompt, paramEdits && Object.keys(paramEdits).length ? capWfEdits(paramEdits) : null, helper.seedScope(workflowPath)); // 按「生成后控制」处理种子（契约见 docs/story-image.md）
      const submitResp = await fetch(`${COMFY_PROXY}prompt?base=${encodeURIComponent(base)}`, {
        method: "POST", headers, body: JSON.stringify({ prompt: finalPrompt }), signal, mode: "same-origin",
      });
      const submitText = await submitResp.text();
      let submitPayload = null;
      try { submitPayload = JSON.parse(submitText); } catch (_) { submitPayload = null; }
      if (!submitResp.ok) {
        const msg = submitPayload?.node_errors ? JSON.stringify(submitPayload.node_errors).slice(0, 200) : `HTTP ${submitResp.status}`;
        throw new Error(`ComfyUI 提交失败（${target.name || base}）：${msg}`);
      }
      const promptId = submitPayload?.prompt_id;
      if (!promptId) throw new Error("ComfyUI 没有返回任务编号，无法跟踪结果。");

      const deadline = Date.now() + comfyWaitMs();
      while (Date.now() < deadline) {
        if (signal?.aborted) throw new Error("已停止生成。");
        await sleep(COMFY_POLL_MS, signal);
        const historyResp = await fetch(
          `${COMFY_PROXY}history/${encodeURIComponent(promptId)}?base=${encodeURIComponent(base)}`,
          { method: "GET", headers, signal, mode: "same-origin" },
        );
        const historyText = await historyResp.text();
        let history = null;
        try { history = JSON.parse(historyText); } catch (_) { history = null; }
        if (!historyResp.ok) throw new Error(history?.error || `HTTP ${historyResp.status}`);
        const entry = history?.[promptId];
        if (!entry) continue;
        const statusStr = entry.status?.status_str;
        if (statusStr === "error") {
          const messages = Array.isArray(entry.status?.messages) ? entry.status.messages : [];
          let text = "";
          for (const m of messages) {
            const detail = Array.isArray(m) ? m[1] : null;
            text = detail?.exception_message || detail?.message || (typeof m === "string" ? m : "") || text;
          }
          throw new Error(text || "ComfyUI 执行失败");
        }
        const outputs = helper.collectOutputs(entry);
        const image = (outputs.images || [])[0];
        if (image) {
          const viewUrl = comfyViewUrl(base, image);
          const blob = await comfyDownload(viewUrl, signal);
          // comfySource：ComfyUI 输出目录里的原文件定位（存盘成功后由 story.js 删除原件，防双份）。
          // base 取**本次那台**——多台时删原件/回溯都按生成机定位（云端机清理本就被 server 拒，静默跳过）。
          return {
            blob, mime: blob.type || "image/png", backendName: target.name,
            comfySource: { base, name: String(image.filename || ""), subfolder: String(image.subfolder || ""), type: String(image.type || "output") },
          }; // 已下载成 Blob，resultToBlob 走 {blob} 直传
        }
        if (entry.status?.status_str === "success" && !(outputs.images || []).length) {
          throw new Error("ComfyUI 执行成功但没出图（检查工作流末端是否接了 SaveImage 等输出节点）。");
        }
      }
      throw new Error(`ComfyUI 生成超时（任务 ${promptId}，机器 ${target.name || base}；可能仍在该机排队，可到对应 ComfyUI 界面查看）。`);
    }
  }

  // 出音频：与 generateImageComfy 同一条管道（钉机/读盘/转换/提交/轮询/冷却/释放），差异：
  // ① 文本注入条件式——无「可写文本提示词字段」的工作流（纯 LoadAudio→…→SaveAudio 转换流）带 refs 时
  //    吞掉该 throw 照常跑，返回 promptInjected=false 由上层告警；没 refs 又没文本槽＝无事可为仍 throw。
  // ② refs＝参考音频（先 hasAudioInput 探槽；无槽只告警不拦＝refNoSlot，传 A 机在 B 机跑必「素材不存在」故同 base）。
  // ③ 产物取 collectOutputs().audios[0]（已按扩展名归桶）；format 取文件名扩展名（代理 content-type 对 opus/m4a 可能缺）。
  async function generateAudioComfy({ prompt, workflowPath, signal, paramEdits, offGroups, authoritative = true, backend = "", refs = null, onNotice } = {}) {
    const helper = COMFY_HELPER();
    if (!helper) throw new Error("ComfyUI 工作流转换器未加载，请刷新页面（需加载 comfy-workflow.js）。");
    if (!workflowPath) throw new Error("没有选中 ComfyUI 工作流，请先在画布 ComfyUI 设置里勾选一个。");
    const cfg = comfyConfig();
    if (!cfg.ready) throw new Error(`ComfyUI 未就绪（缺：${cfg.missing.join("、")}）。`);
    return withComfyTarget(backend, (target) => runAudioComfy(target, {
      prompt, workflowPath, signal, paramEdits, offGroups, authoritative, refs,
    }), { onNotice });
  }

  async function runAudioComfy(target, { prompt, workflowPath, signal, paramEdits, offGroups, authoritative, refs }) {
    const helper = COMFY_HELPER();
    const base = target.base;
    const key = target.apiKey || "";
    const headers = comfyHeaders({ apiKey: key });
    let refDropped = 0, refNoSlot = false;
    {
      const types = await comfyObjectInfo(base, key);
      const basePrompt = await comfyReadWorkflow(base, key, workflowPath, { offGroups: offGroups || [], types, force: true });
      if (authoritative) clearBakedTemplates(basePrompt);
      let promptInjected = false;
      let finalPrompt = basePrompt;
      const text = String(prompt || "").trim();
      if (text) {
        try { finalPrompt = injectPrompt(basePrompt, text); promptInjected = true; }
        catch (error) {
          // 纯音频转换流无文本槽合法（refs 就是输入）；无 refs 时按原口径报错给出路
          if (refs && refs.length && /没有可写入的文本提示词字段/.test(String(error?.message || ""))) finalPrompt = basePrompt;
          else throw error;
        }
      }
      if (paramEdits && Object.keys(paramEdits).length) {
        finalPrompt = helper.applyEdits(finalPrompt, capWfEdits(paramEdits));
      }

      // 参考音频：探槽→逐张上传（upload/image 同端点、字段名 image，story-video 已实证传音频可行）→注入。
      if (refs && refs.length) {
        if (!hasAudioInput(finalPrompt)) refNoSlot = true;
        else {
          const uploaded = [];
          for (const ref of refs) {
            if (signal?.aborted) throw new Error("已停止生成。");
            const form = new FormData();
            form.append("image", ref.blob, ref.name || "ref.mp3");
            const upResp = await fetch(`${COMFY_PROXY}upload/image?base=${encodeURIComponent(base)}`, {
              method: "POST", headers, body: form, signal, mode: "same-origin",
            });
            const upText = await upResp.text();
            let up = null;
            try { up = JSON.parse(upText); } catch (_) { up = null; }
            if (!upResp.ok) throw new Error(`上传参考音频失败 HTTP ${upResp.status}（${target.name || base}）`);
            if (!up?.name) throw new Error("ComfyUI 上传没返回文件名，无法注入参考音频。");
            uploaded.push({ name: up.name, subfolder: up.subfolder || "", type: up.type || "input" });
          }
          const applied = applyRefAudios(finalPrompt, uploaded, { authoritative, types });
          refDropped = applied.dropped || 0; // 不轮转复用：超槽位条数只告警
        }
      }

      helper.stampOutputPrefix(finalPrompt); // 盖唯一输出后缀：并行任务防撞名取串图（契约见 docs/story-image.md）
      helper.randomizeSeeds(finalPrompt, paramEdits && Object.keys(paramEdits).length ? capWfEdits(paramEdits) : null, helper.seedScope(workflowPath)); // 按「生成后控制」处理种子（契约见 docs/story-image.md）
      const submitResp = await fetch(`${COMFY_PROXY}prompt?base=${encodeURIComponent(base)}`, {
        method: "POST", headers, body: JSON.stringify({ prompt: finalPrompt }), signal, mode: "same-origin",
      });
      const submitText = await submitResp.text();
      let submitPayload = null;
      try { submitPayload = JSON.parse(submitText); } catch (_) { submitPayload = null; }
      if (!submitResp.ok) {
        const msg = submitPayload?.node_errors ? JSON.stringify(submitPayload.node_errors).slice(0, 200) : `HTTP ${submitResp.status}`;
        throw new Error(`ComfyUI 提交失败（${target.name || base}）：${msg}`);
      }
      const promptId = submitPayload?.prompt_id;
      if (!promptId) throw new Error("ComfyUI 没有返回任务编号，无法跟踪结果。");

      const deadline = Date.now() + comfyWaitMs();
      while (Date.now() < deadline) {
        if (signal?.aborted) throw new Error("已停止生成。");
        await sleep(COMFY_POLL_MS, signal);
        const historyResp = await fetch(
          `${COMFY_PROXY}history/${encodeURIComponent(promptId)}?base=${encodeURIComponent(base)}`,
          { method: "GET", headers, signal, mode: "same-origin" },
        );
        const historyText = await historyResp.text();
        let history = null;
        try { history = JSON.parse(historyText); } catch (_) { history = null; }
        if (!historyResp.ok) throw new Error(history?.error || `HTTP ${historyResp.status}`);
        const entry = history?.[promptId];
        if (!entry) continue;
        const statusStr = entry.status?.status_str;
        if (statusStr === "error") {
          const messages = Array.isArray(entry.status?.messages) ? entry.status.messages : [];
          let errText = "";
          for (const m of messages) {
            const detail = Array.isArray(m) ? m[1] : null;
            errText = detail?.exception_message || detail?.message || (typeof m === "string" ? m : "") || errText;
          }
          throw new Error(errText || "ComfyUI 执行失败");
        }
        const outputs = helper.collectOutputs(entry);
        const audio = (outputs.audios || [])[0];
        if (audio) {
          const blob = await comfyDownload(comfyViewUrl(base, audio), signal);
          const name = String(audio.filename || "");
          const format = audioFormatOf(name);
          return {
            blob, mime: blob.type || AUDIO_MIME_BY_EXT[format] || "audio/mpeg", format,
            backendName: target.name, promptInjected, refDropped, refNoSlot,
            comfySource: { base, name, subfolder: String(audio.subfolder || ""), type: String(audio.type || "output") },
          };
        }
        if (statusStr === "success" && !(outputs.audios || []).length) {
          throw new Error("ComfyUI 执行成功但没出音频（检查工作流末端是否接了 SaveAudio 等音频输出节点）。");
        }
      }
      throw new Error(`ComfyUI 生成超时（任务 ${promptId}，机器 ${target.name || base}；可能仍在该机排队，可到对应 ComfyUI 界面查看）。`);
    }
  }

  const AUDIO_MIME_BY_EXT = { mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", opus: "audio/opus", m4a: "audio/mp4", aac: "audio/aac" };
  function audioFormatOf(filename) {
    const m = String(filename || "").match(/\.([a-z0-9]+)$/i);
    const ext = m ? m[1].toLowerCase() : "";
    return AUDIO_MIME_BY_EXT[ext] ? ext : "mp3";
  }

  function comfyViewUrl(base, item) {
    const params = new URLSearchParams({
      filename: String(item.filename || ""),
      type: String(item.type || "output"),
      subfolder: String(item.subfolder || ""),
      rand: String(Math.random()),
      base: normalizeComfyUrl(base),
    });
    return `${COMFY_PROXY}view?${params.toString()}`;
  }

  async function comfyDownload(viewUrl, signal) {
    const response = await fetch(viewUrl, { mode: "same-origin", cache: "no-store", signal });
    if (!response.ok) throw new Error(`下载 ComfyUI 结果失败 HTTP ${response.status}`);
    const blob = await response.blob();
    if (blob.size === 0) throw new Error("下载到的结果为空。");
    return blob;
  }

  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      if (signal) signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("已停止生成。")); }, { once: true });
    });
  }

  // ComfyUI 后端就绪探测（不 throw，给 UI 灰按钮用）：有 active 配置且至少一个已勾选工作流。
  function comfyReady() {
    return comfyConfig().ready;
  }

  /* ---- 工作流虚拟模板：公共层 canvas/wf-templates.js（__MS_WF_TPL__），此处薄转发保旧调用名 ----
     选择器 token：`tpl:<模板id>@<模式序号>`＝模板模式（解析成真实工作流 path），裸 path＝原始工作流。
     offGroups/wfparams/pins 一律按解析后的真实 path 分桶，天然实现「按模式记忆参数」。 */
  const WF_TPL = () => window.__MS_WF_TPL__;
  async function wfTemplates(force) {
    const m = WF_TPL();
    return m ? m.load(force) : [];
  }
  function wfTplToken(id, modeIdx) { return WF_TPL() ? WF_TPL().token(id, modeIdx) : `tpl:${id}@${modeIdx}`; }
  // token → { tpl, modeIdx, mode, path }；非模板 token 或模板/模式已被删 → null（调用方回落裸 path）
  function wfTplResolve(list, token) { return WF_TPL() ? WF_TPL().resolve(list, token) : null; }
  // 白名单过滤（def 同步改面板基线）：返回 { list, missing }，见 wf-templates.js。
  function wfTplFilterFields(fields, schemaFields) {
    return WF_TPL() ? WF_TPL().filterFields(fields, schemaFields) : { list: fields, missing: [] };
  }
  // 分组白名单（groups/auth）：胶囊过滤 / 选入模板播种 / auth 默认，契约见 wf-templates.js
  function wfTplVisibleGroups(mode, groups) { return WF_TPL() ? WF_TPL().visibleGroups(mode, groups) : groups; }
  function wfTplSeedOff(mode, groups, seed) { return WF_TPL() ? WF_TPL().seedOff(mode, groups, seed) : (Array.isArray(seed) ? seed.slice() : []); }
  function wfTplEffectiveOff(mode, groups, seed, userOff) { return WF_TPL() ? WF_TPL().effectiveOff(mode, groups, seed, userOff) : (Array.isArray(userOff) ? userOff : []); }
  function wfTplAuthDef(mode) { return WF_TPL() ? WF_TPL().authDef(mode) : null; }

  window.__MS_STORY_IMG__ = {
    imageConfig, generateImage, resultToBlob, familyOf, refCapFor,
    // 图片 API 中转 / 模型（只读画布配置，供确认台切换，不写回）
    activeImageProfile, resolveImageConfig, imageTransits, transitDefaultModel, imageModelCandidates,
    // 价目表（画布 usage-meter 同源）：模型下拉追加「（单价 · 分辨率）」后缀
    priceLabel, priceSpecLabel,
    // ComfyUI 后端
    comfyConfig, comfyReady, comfyWorkflowList, comfyCheckedWorkflows, comfyImageWorkflows, generateImageComfy,
    comfyAudioWorkflows, generateAudioComfy, withComfyTarget,
    comfyWorkflowFields, capWfParam, capWfEdits, comfySecondsField,
    comfyReadWorkflow, comfyWorkflowGroups, comfyObjectInfo,
    applyRefImages, applyRefAudios, hasAudioInput, hasImageInput, applyRefVideos, hasVideoInput, applyDtMediaState, clearBakedTemplates,
    // 工作流虚拟模板（data/wf-templates.json）
    wfTemplates, wfTplToken, wfTplResolve, wfTplFilterFields,
    wfTplVisibleGroups, wfTplSeedOff, wfTplEffectiveOff, wfTplAuthDef,
  };
})();
