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

  /* ===== 图片配置：active profile + builtin 卡的真 Key/BaseUrl 兜底 ===== */
  // 返回 { base, key, model, family, ready, missing[] }；缺项不 throw，交给 UI 灰掉按钮。
  function imageConfig() {
    const stored = readJson(PROFILES_KEY, null);
    const profiles = Array.isArray(stored?.profiles) ? stored.profiles : [];
    let profile = profiles.find((p) => p.id === stored?.activeId) || profiles.find((p) => p.builtin) || profiles[0] || null;
    if (!profile) {
      return { base: "", key: "", model: "", family: "banana", ready: false, missing: ["还没有图片 API 配置，请先到「设置 · API设置」添加并启用一个图片模型"] };
    }
    const settings = readJson(SETTINGS_KEY, null);
    const vendor = settings?.state?.vendorConfigs?.[VENDOR_ID] || {};
    let base;
    let key;
    if (profile.builtin) {
      base = normalizeBase(vendor.baseUrlOverride || profile.baseUrl || "") || normalizeBase(DEFAULT_BASE_URL);
      key = vendor.apiKey || profile.apiKey || "";
    } else {
      base = normalizeBase(profile.baseUrl || "");
      key = profile.apiKey || "";
    }
    const model = pickImageModel(profile, readJson(CHOICE_KEY, null));
    const missing = [];
    if (!base) missing.push("接口地址（Base URL）");
    if (!key) missing.push("API 密钥");
    if (!model) missing.push("图片模型名");
    const family = model ? familyOf(model) : "banana";
    return { base, key, model, family, ready: missing.length === 0, missing };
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
    const pool = selected.length ? selected : catalog;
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

  /* ===== 云雾/openlux 原生：banana→:generateContent，gpt→/v1/images/generations ===== */
  async function submitNative({ base, apiKey, model, prompt, aspectRatio, imageSize, signal }) {
    const family = familyOf(model);
    let url, body;
    if (family === "gpt") {
      url = `${base}/v1/images/generations`;
      body = JSON.stringify({
        model, prompt: prompt || " ",
        size: pixelSizeFromSize({ size: "", model, aspectRatio: aspectRatio || "16:9", imageSize: imageSize || "2K" }),
      });
    } else {
      url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      body = JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt || " " }] }],
        generationConfig: { imageConfig: { aspectRatio: aspectRatio || "16:9", imageSize: (imageSize || "2K").toUpperCase() } },
      });
    }
    const response = await withTimeout(
      (sig) =>
        requestUpstream(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${apiKey}` },
          body,
          signal: sig,
        }),
      90 * 1000,
      signal,
    );
    const { payload, text } = await readResponsePayload(response);
    if (!response.ok) throw upstreamError("出图", response, payload, text);
    const found = extractUrls(payload) || extractNativeImages(payload);
    if (found.length) return found;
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

  /* ===== 对外：出图，返回 { dataUrl } 或 { url } ===== */
  async function generateImage({ prompt, size, aspectRatio, imageSize, model, signal } = {}) {
    const cfg = imageConfig();
    const modelName = model || cfg.model;
    if (!cfg.ready || !modelName) {
      throw new Error(`图片 API 未就绪（缺少：${cfg.missing.join("、")}）。请先到「设置 · API设置」补全图片 API 配置。`);
    }
    const isGrsai = /grsai/i.test(cfg.base);
    let urls;
    if (isGrsai) {
      urls = await submitGrsai({ base: cfg.base, apiKey: cfg.key, model: modelName, prompt, size, aspectRatio, imageSize, urls: [], signal });
    } else {
      urls = await submitNative({ base: cfg.base, apiKey: cfg.key, model: modelName, prompt, aspectRatio, imageSize, signal });
    }
    const result = urls[0] || "";
    if (!result) throw new Error("出图未返回图片地址。");
    if (/^data:image\//i.test(result)) return { dataUrl: result };
    return { url: result };
  }

  // 出图结果 → 可写盘的 Blob。dataUrl 直接解码；远程 URL 走 fetch（跨域被拦时走 proxy 取 body）。
  async function resultToBlob(result, signal) {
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

  window.__MS_STORY_IMG__ = { imageConfig, generateImage, resultToBlob, familyOf };
})();
