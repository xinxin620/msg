(() => {
  "use strict";

  const PROFILES_KEY = "manshiguang:canvas-api-profiles";
  const SETTINGS_KEY = "canvas-api-settings";
  const CHOICE_KEY = "manshiguang:canvas-model-choice";
  const STYLE_ID = "ms-model-patch-style";
  const VENDOR_ID = "yunwu";
  const POLL_INTERVAL_MS = 2500;
  const POLL_TIMEOUT_MS = 6 * 60 * 1000;
  const GENERATE_ENDPOINT = "/v1/api/generate";
  const RESULT_ENDPOINT = "/v1/api/result";


  const state = {
    choice: {},
    lastPicked: "",
    renderQueued: false,
  };

  function readJson(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage may be unavailable in private mode */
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
    } catch {
      return text.replace(/\/+$/, "");
    }
  }

  function activeProfile() {
    const stored = readJson(PROFILES_KEY, null);
    const profiles = Array.isArray(stored?.profiles) ? stored.profiles : [];
    return profiles.find((profile) => profile.id === stored?.activeId) || null;
  }

  function activeBase() {
    const profile = activeProfile();
    if (!profile) return "";
    if (profile.builtin) return normalizeBase(profile.baseUrl || "") || "https://api.openlux.ai";
    return normalizeBase(profile.baseUrl || "");
  }

  function isRemotePlatform(base) {
    return Boolean(base) && !/openlux\.ai/i.test(base);
  }

  function selectedModelsForActiveProfile() {
    const profile = activeProfile();
    if (!profile || profile.builtin) return [];
    const selected = Array.isArray(profile.selectedModels)
      ? profile.selectedModels
      : [];
    // 两态口径：启用集＝selected−disabled（缺省＝全启用，旧数据兼容）；禁用＝退出节点下拉与接管
    const disabled = new Set(
      (Array.isArray(profile.disabledModels) ? profile.disabledModels : [])
        .map((model) => String(model || "").trim()),
    );
    const catalog = Array.isArray(profile.modelCatalog)
      ? new Set(profile.modelCatalog)
      : null;
    const seen = new Set();
    return selected
      .map((model) => String(model || "").trim())
      .filter((model) => {
        if (!model || seen.has(model)) return false;
        if (disabled.has(model)) return false;
        if (catalog && !catalog.has(model)) return false;
        seen.add(model);
        return true;
      });
  }

  // 图片卡「模型名」框（同 text/video/voice 的 textModel）：第三方出图默认模型。
  // 仅当它在启用集里才算数，否则交回 lastPicked/家族/首个启用项兜底。
  function activeImageModel() {
    const profile = activeProfile();
    if (!profile || profile.builtin) return "";
    return String(profile.imageModel || "").trim();
  }

  function clearStaleChoices(models) {
    const allowed = new Set(models);
    let changed = false;
    for (const family of ["banana", "gpt"]) {
      if (state.choice[family] && !allowed.has(state.choice[family])) {
        delete state.choice[family];
        changed = true;
      }
    }
    if (state.lastPicked && !allowed.has(state.lastPicked)) {
      state.lastPicked = "";
      changed = true;
    }
    if (changed) persistChoice();
  }

  function persistChoice() {
    writeJson(CHOICE_KEY, {
      ...state.choice,
      lastPicked: state.lastPicked,
    });
  }

  function chosenModelFor(models, family) {
    // 出图「显示什么就发什么」的唯一判定：节点在出图下拉点过的 lastPicked →
    // 图片卡「模型名」框 imageModel → 本请求家族上次选的 → 两家族上次选的。
    // 标签（patchTrigger/buildList）与 fetch 改写实发都必须走这里，别再各写一份优先级。
    const imageModel = activeImageModel();
    const familyChoice = family ? state.choice[family] : "";
    return (
      [state.lastPicked, imageModel, familyChoice, state.choice.gpt, state.choice.banana].find(
        (model) => model && models.includes(model),
      ) || ""
    );
  }

  function apiKeyFor(base) {
    const profile = activeProfile();
    if (profile && !profile.builtin) {
      return profile.apiKey || "";
    }
    if (profile && normalizeBase(profile.baseUrl || "") === base && profile.apiKey) {
      return profile.apiKey;
    }
    const settings = readJson(SETTINGS_KEY, null);
    return settings?.state?.vendorConfigs?.[VENDOR_ID]?.apiKey || "";
  }

  /* Keep the bundle's own vendor config pointing at the normalized Base URL,
     so requests never end up as ".../v1/draw/completions/v1/images/...". */
  function persistNormalizedBase() {
    const profile = activeProfile();
    if (!profile) return;
    const base = normalizeBase(profile.baseUrl || "");
    if (!base) return;
    const settings = readJson(SETTINGS_KEY, null);
    if (!settings || typeof settings !== "object") return;
    const current = settings.state?.vendorConfigs?.[VENDOR_ID] || {};
    if (current.baseUrlOverride === base && current.enabled === true) return;
    settings.state = settings.state || {};
    settings.state.vendorConfigs = {
      ...(settings.state.vendorConfigs || {}),
      [VENDOR_ID]: { ...current, enabled: true, baseUrlOverride: base },
    };
    writeJson(SETTINGS_KEY, settings);
  }


  function familyOf(model) {
    return /gpt-image/i.test(model) ? "gpt" : "banana";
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
    "1:1": "1024x1024",
    "16:9": "1672x941",
    "9:16": "941x1672",
    "4:3": "1443x1090",
    "3:4": "1090x1443",
    "3:2": "1536x1024",
    "2:3": "1024x1536",
    "5:4": "1408x1120",
    "4:5": "1120x1408",
    "21:9": "1920x832",
    "9:21": "832x1920",
    "1:2": "896x1792",
    "2:1": "1792x896",
  };

  function normalizeRatio(value) {
    const text = String(value || "").trim();
    return /^(?:auto|\d+:\d+)$/i.test(text) ? text.toLowerCase() : "";
  }

  function ratioFromSize(size) {
    const text = String(size || "").trim();
    const ratio = normalizeRatio(text);
    if (ratio) return ratio;
    const match = /^(\d+)x(\d+)$/i.exec(text);
    if (!match) return "";
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!width || !height) return "";
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    const divisor = gcd(width, height);
    return `${width / divisor}:${height / divisor}`;
  }

  function imageSizeFromSize(size) {
    const text = String(size || "").trim();
    if (/^4k$/i.test(text)) return "4K";
    if (/^2k$/i.test(text)) return "2K";
    if (/^1k$/i.test(text)) return "1K";
    const match = /^(\d+)x(\d+)$/i.exec(text);
    if (!match) return "1K";
    const max = Math.max(Number(match[1]), Number(match[2]));
    if (max >= 3000) return "4K";
    if (max >= 1800) return "2K";
    return "1K";
  }

  function isPremiumGpt(model) {
    return /gpt-image-2-vip|2\.5-flare|2\.5-sunburst/i.test(model);
  }

  function pixelSizeFromSize({ size, model, aspectRatio, imageSize }) {
    const text = String(size || "").trim();
    if (/^\d+x\d+$/i.test(text)) return text;
    const ratio = normalizeRatio(aspectRatio) || ratioFromSize(text);
    if (ratio === "auto") return "auto";
    const resolution = imageSize || imageSizeFromSize(text);
    if (isPremiumGpt(model)) {
      const sizes = GPT_RATIO_SIZES[ratio];
      return (
        sizes?.[resolution] ||
        sizes?.["1K"] ||
        sizes?.["2K"] ||
        sizes?.["4K"] ||
        "1024x1024"
      );
    }
    return GPT_2_RATIO_SIZES[ratio] || (ratio ? ratio : "1024x1024");
  }

  function qualityForModel(model, size, fallbackImageSize) {
    const resolution = fallbackImageSize || imageSizeFromSize(size);
    if (/gpt-image-2\.5-sunburst/i.test(model)) {
      if (resolution === "4K") return "high";
      return resolution === "2K" ? "medium" : "low";
    }
    if (/gpt-image-2\.5-flare/i.test(model)) {
      return resolution === "1K" ? "low" : "medium";
    }
    if (/gpt-image-2-vip/i.test(model)) return "medium";
    return "auto";
  }

  function buildGenerateBody({ model, prompt, size, aspectRatio, imageSize, urls }) {
    const family = familyOf(model);
    const images = Array.isArray(urls) ? urls : [];
    const ratio = normalizeRatio(aspectRatio) || ratioFromSize(size) || "auto";
    const resolution = imageSize || imageSizeFromSize(size);
    if (family === "banana") {
      return {
        model,
        prompt: prompt || " ",
        images,
        aspectRatio: ratio,
        imageSize: resolution,
        replyType: "async",
      };
    }
    return {
      model,
      prompt: prompt || " ",
      images,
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
      ["url", "image_url", "file_url"].forEach((key) => push?.(data?.[key]));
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

  async function readRequestBody(body) {
    if (typeof body === "string") {
      try {
        return { kind: "json", value: JSON.parse(body) };
      } catch {
        return { kind: "text", value: body };
      }
    }
    if (body instanceof FormData) {
      const fields = {};
      const files = [];
      for (const [key, value] of body.entries()) {
        if (typeof value === "string") fields[key] = value;
        else if (value instanceof Blob) files.push(value);
      }
      return { kind: "form", fields, files };
    }
    return { kind: "other", value: body };
  }

  async function blobToDataUrl(blob) {
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("read failed"));
      reader.readAsDataURL(blob);
    });
  }

  function addImageValue(value, output, fallbackMime = "image/png") {
    if (value == null) return;
    if (typeof value === "string") {
      const text = value.trim();
      if (!text) return;
      if (/^data:image\//i.test(text) || /^https?:\/\//i.test(text)) {
        output.push(text);
      } else if (/^[A-Za-z0-9+/=\s]+$/.test(text) && text.replace(/\s+/g, "").length > 64) {
        output.push(`data:${fallbackMime};base64,${text.replace(/\s+/g, "")}`);
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => addImageValue(item, output, fallbackMime));
      return;
    }
    if (typeof value !== "object") return;

    const mime =
      String(
        value.mime_type || value.mimeType || value.metadata?.mimeType || fallbackMime,
      ) || fallbackMime;
    const base64 = value.data || value.base64 || value.image_base64 || value.imageBase64;
    if (typeof base64 === "string" && base64.trim() && !/^https?:\/\//i.test(base64)) {
      const text = base64.trim();
      if (/^data:image\//i.test(text)) output.push(text);
      else output.push(`data:${mime};base64,${text}`);
    }
    [
      value.url,
      value.image_url,
      value.imageUrl,
      value.file_url,
      value.fileUrl,
      value.file_uri,
      value.fileUri,
    ].forEach((item) => addImageValue(item, output, mime));
    [
      value.inline_data,
      value.inlineData,
      value.file_data,
      value.fileData,
      value.source,
    ].forEach((item) => addImageValue(item, output, mime));
  }

  function geminiParts(payload) {
    const parts = [];
    const contents = Array.isArray(payload?.contents) ? payload.contents : [];
    contents.forEach((content) => {
      if (Array.isArray(content?.parts)) parts.push(...content.parts);
    });
    return parts;
  }

  function parseGeminiRequest(payload) {
    const parts = geminiParts(payload);
    const prompts = [];
    const images = [];
    parts.forEach((part) => {
      if (typeof part?.text === "string" && part.text.trim()) prompts.push(part.text.trim());
      addImageValue(part?.inline_data || part?.inlineData, images);
      addImageValue(part?.file_data || part?.fileData, images);
    });
    const generationConfig = payload?.generationConfig || payload?.generation_config || {};
    const imageConfig = generationConfig.imageConfig || generationConfig.image_config || {};
    return {
      prompt: prompts.join("\n").trim(),
      size: "",
      aspectRatio: normalizeRatio(imageConfig.aspectRatio || imageConfig.aspect_ratio),
      imageSize: String(imageConfig.imageSize || imageConfig.image_size || "").toUpperCase(),
      images,
    };
  }

  function parseOpenAiRequest(parsed) {
    const fields = parsed.kind === "json" ? parsed.value || {} : parsed.kind === "form" ? parsed.fields || {} : {};
    const images = [];
    [
      fields.image,
      fields.images,
      fields.reference_image,
      fields.reference_images,
      fields.referenceImage,
      fields.referenceImages,
    ].forEach((value) => addImageValue(value, images));
    return {
      fields,
      prompt: typeof fields.prompt === "string" ? fields.prompt.trim() : String(fields.prompt || "").trim(),
      size: String(fields.size || "").trim(),
      aspectRatio: "",
      imageSize: "",
      images,
    };
  }

  async function parseRequest(kind, parsed) {
    const request =
      kind === "gemini"
        ? parseGeminiRequest(parsed.kind === "json" ? parsed.value : {})
        : parseOpenAiRequest(parsed);
    const images = [...(request.images || [])];
    if (parsed.kind === "form" && parsed.files?.length) {
      for (const file of parsed.files) images.push(await blobToDataUrl(file));
    }
    request.urls = [...new Set(images.filter(Boolean))];
    return request;
  }

  function withTimeout(promise, ms) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    return promise(controller.signal).finally(() => clearTimeout(timer));
  }

  async function readResponsePayload(response) {
    const text = await response.text();
    if (!text.trim()) return { payload: null, text: "" };
    try {
      return { payload: JSON.parse(text), text };
    } catch {
      return { payload: null, text };
    }
  }

  function upstreamMessage(payload, text) {
    const error = payload?.error;
    const value =
      (error && typeof error === "object" ? error.message || error.type || JSON.stringify(error) : error) ||
      payload?.errorMessage ||
      payload?.fail_reason ||
      payload?.msg ||
      payload?.message ||
      text ||
      "上游未返回错误正文";
    const message = String(value).replace(/\s+/g, " ").trim();
    return message.length > 600 ? `${message.slice(0, 600)}…` : message;
  }

  function upstreamError(label, response, payload, text) {
    return new Error(`${label} HTTP ${response.status}: ${upstreamMessage(payload, text)}`);
  }

  async function pollGrsaiResult({ base, apiKey, taskId }) {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      const response = await fetch(
        `${base}${RESULT_ENDPOINT}?id=${encodeURIComponent(taskId)}`,
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
        },
      );
      const { payload, text } = await readResponsePayload(response);
      if (!response.ok) throw upstreamError("Grsai 查询结果", response, payload, text);
      if (payload?.error) {
        throw new Error(`Grsai 查询结果: ${upstreamMessage(payload, text)}`);
      }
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

  async function submitGrsai({ base, apiKey, model, prompt, size, aspectRatio, imageSize, urls }) {
    const body = buildGenerateBody({ model, prompt, size, aspectRatio, imageSize, urls });
    const response = await withTimeout(
      (signal) =>
        fetch(`${base}${GENERATE_ENDPOINT}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal,
        }),
      90 * 1000,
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
    if (!taskId) {
      throw new Error(`Grsai 未返回图片地址或任务 ID：${upstreamMessage(payload, text)}`);
    }
    return pollGrsaiResult({ base, apiKey, taskId });
  }

  function jsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  function drawTargetKind(url) {
    const path = String(url || "").split("?")[0];
    if (/\/v1\/images\/(generations|edits)\/?$/i.test(path)) return "openai";
    if (/\/v1beta\/models\/[^/]+:generateContent\/?$/i.test(path)) return "gemini";
    return "";
  }

  const originalFetch = window.fetch.bind(window);

  /* ---------- 云雾图片 opt-in 改写 ----------
     第三方(grsai)走下面整条重建；云雾图片请求本不经补丁（bundle 原生现算 model）。
     这里在「云雾卡模型名框有值」时**就地**换 model，其余原样放行：
     - 留空＝完全不接管，云雾出图与今天逐字节一致（零风险，可随时清空回退）。
     - 端点由 bundle 按家族选：gemini/banana→:generateContent（model 在 URL），
       gpt-image→/v1/images/generations（model 在 body）。跨家族不改（端点会错、必失败）。
     - 语音 gemini-*-tts 也走 :generateContent，按 tts/audio/speech 名单跳过，绝不误伤配音。 */

  function yunwuImageModel() {
    const profile = activeProfile();
    if (!profile || !profile.builtin) return "";
    return String(profile.imageModel || "").trim();
  }

  const VOICE_NAME_RE = /tts|audio|speech|realtime|transcri|whisper|embed/i;
  const isVoiceName = (m) => VOICE_NAME_RE.test(String(m || ""));
  const isGptImageName = (m) => /gpt-image/i.test(String(m || ""));

  // 命中云雾图片端点、框里有值、家族兼容 → 返回改写后的 fetch 参数；否则 null＝原样放行。
  async function rewriteYunwuImage(url, input, init) {
    const target = drawTargetKind(url); // "gemini" | "openai" | ""
    if (!target) return null;
    const model = yunwuImageModel();
    if (!model || isVoiceName(model)) return null; // 留空 / 语音名＝不接管
    try {
      if (target === "gemini") {
        const m = /(\/v1beta\/models\/)([^/]+)(:generateContent)/i.exec(url);
        if (!m) return null;
        const current = decodeURIComponent(m[2]);
        if (isVoiceName(current)) return null; // 语音 generateContent 放行
        if (isGptImageName(current) || isGptImageName(model)) return null; // 家族不符不改
        const next =
          url.slice(0, m.index) + m[1] + encodeURIComponent(model) + m[3] + url.slice(m.index + m[0].length);
        return { input: next, init };
      }
      // openai /v1/images/generations|edits：model 在 body
      if (typeof init?.body !== "string") return null;
      let payload;
      try {
        payload = JSON.parse(init.body);
      } catch {
        return null;
      }
      if (!payload || typeof payload !== "object") return null;
      const current = String(payload.model || "");
      if (isVoiceName(current)) return null;
      if (!isGptImageName(current) || !isGptImageName(model)) return null;
      payload.model = model;
      return { input, init: { ...init, body: JSON.stringify(payload) } };
    } catch {
      return null; // 任何异常都不接管，保原样
    }
  }

  window.fetch = async function patchedFetch(input, init) {
    const url = typeof input === "string" ? input : input?.url || "";
    const base = activeBase();
    const targetKind = drawTargetKind(url);
    if (!targetKind || !isRemotePlatform(base) || !/grsai/i.test(base)) {
      // 非 grsai 的图片端点＝云雾：尝试 opt-in 就地改写，失败/不适用则原样放行
      if (targetKind) {
        const rewritten = await rewriteYunwuImage(url, input, init);
        if (rewritten) return originalFetch(rewritten.input, rewritten.init);
      }
      return originalFetch(input, init);
    }
    try {
      const parsed = await readRequestBody(init?.body);
      const request = await parseRequest(targetKind, parsed);
      const requestedModel =
        targetKind === "gemini"
          ? decodeURIComponent(
              String(url).match(/\/v1beta\/models\/([^/]+):generateContent/i)?.[1] || "",
            )
          : String(request.fields?.model || "");
      const family = familyOf(requestedModel);
      const selectedModels = selectedModelsForActiveProfile();
      if (!selectedModels.length) {
        throw new Error("当前第三方 API 配置没有已启用的模型，请先到「图片API来源设置」拉取、勾选并启用。");
      }
      // 触发标签显示的是 lastPicked（patchTrigger 全局改写），但新建节点的
      // data.model 仍是 bundle 默认（banana 家族）：只按请求家族取 choice 会
      // 把用户没选过的默认家族旧模型（如 nano-banana-fast）发出去，与标签不符。
      // 一律优先 lastPicked，保证「显示什么就发什么」。
      // 与节点标签同一判定（chosenModelFor），保证「显示什么就发什么」
      const chosen =
        chosenModelFor(selectedModels, family) ||
        selectedModels.find((model) => familyOf(model) === family) ||
        selectedModels[0];
      if (!chosen) {
        throw new Error("当前第三方 API 配置没有可用模型。");
      }
      const apiKey = apiKeyFor(base);
      if (!apiKey) throw new Error("当前第三方 API 配置缺少 API Key。");
      const found = await submitGrsai({
        base,
        apiKey,
        model: chosen,
        prompt: request.prompt,
        size: request.size,
        aspectRatio: request.aspectRatio,
        imageSize: request.imageSize,
        urls: request.urls,
      });
      return jsonResponse({ created: Math.floor(Date.now() / 1000), data: found.map((item) => ({ url: item })) });
    } catch (error) {
      return jsonResponse({ error: { message: error?.message || String(error) } }, 400);
    }
  };

  /* ---------- dropdown injection ---------- */

  function loadChoice() {
    const stored = readJson(CHOICE_KEY, null);
    const choice = stored && typeof stored === "object" ? { ...stored } : {};
    state.lastPicked =
      typeof choice.lastPicked === "string" ? choice.lastPicked : "";
    delete choice.lastPicked;
    state.choice = choice;
  }

  function modelSelectOf(dropdown) {
    const panel = dropdown.closest(".action-panel");
    if (!panel || !panel.classList.contains("action-panel--image")) return null;
    const select = dropdown.parentElement;
    if (!select || !select.classList.contains("action-panel__model-select")) return null;
    const left = select.closest(".action-panel__left");
    if (!left) return null;
    return left.querySelector(".action-panel__model-select") === select ? select : null;
  }

  function nativeItems(dropdown) {
    return [...dropdown.children].filter(
      (node) => node.tagName === "BUTTON" && node.classList.contains("action-panel__dropdown-item"),
    );
  }

  function labelOf(button) {
    return button.querySelector(".action-panel__model-info .name")?.textContent?.trim() || button.textContent?.trim() || "";
  }

  function presetOfFamily(items, family) {
    if (family === "gpt") {
      return items.find((item) => /^gpt/i.test(labelOf(item))) || items[items.length - 1];
    }
    return items.find((item) => /香蕉\s*pro|nano-banana-pro/i.test(labelOf(item))) || items[0];
  }

  // 节点下拉模型名后追加「（单价 · 分辨率）」（如「gpt-image-2.6（0.03元/次 · 1K）」）。
  // 规格表没抄分辨率就只剩单价；两表都没有的返回裸名，不猜。
  function withPrice(base, model) {
    try {
      const U = window.__MS_USAGE__;
      const suffix = U?.priceSpecLabel?.(base, model) ?? U?.priceLabel?.(base, model) ?? "";
      return String(model || "") + (suffix || "");
    } catch {
      return String(model || "");
    }
  }

  function buildList(dropdown, base) {
    const models = selectedModelsForActiveProfile();
    const chosenModel = chosenModelFor(models);
    const wrap = document.createElement("div");
    wrap.className = "ms-model-list";
    wrap.setAttribute("data-ms-model-list", "1");

    const header = document.createElement("div");
    header.className = "ms-model-list__header";
    let host = base;
    try { host = new URL(base).host; } catch { /* keep base */ }
    header.textContent = `已选模型 · ${host}`;
    wrap.appendChild(header);

    const items = nativeItems(dropdown);
    for (const model of models) {
      const family = familyOf(model);
      const isActive = chosenModel === model;
      const button = document.createElement("button");
      button.type = "button";
      button.className = `action-panel__dropdown-item ms-model-item${isActive ? " active" : ""}`;
      button.innerHTML = `<svg class="ms-model-item__icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"></rect><circle cx="8.6" cy="8.6" r="1.6"></circle><path d="M20.4 15.4 15 10 5.6 20.4"></path></svg><div class="action-panel__model-info"><span class="name"></span></div>`;
      button.querySelector(".name").textContent = withPrice(base, model);
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const preset = presetOfFamily(items, family);
        if (!preset) return;
        state.choice[family] = model;
        state.lastPicked = model;
        persistChoice();
        preset.click();
        window.setTimeout(() => {
          patchTrigger();
          queueRender();
        }, 0);
      });
      wrap.appendChild(button);
    }
    if (!models.length) {
      const note = document.createElement("div");
      note.className = "ms-model-list__empty";
      note.textContent = "当前第三方配置还没有启用模型。请到「模型与接口设置 → 图片API来源设置」拉取、勾选并启用。";
      wrap.appendChild(note);
    }
    return wrap;
  }

  function enhanceDropdown(dropdown, base) {
    if (!modelSelectOf(dropdown)) return;
    const models = selectedModelsForActiveProfile();
    const signature = [base, models.join(","), chosenModelFor(models)].join("|");
    if (dropdown.getAttribute("data-ms-model-signature") === signature) return;
    dropdown.setAttribute("data-ms-model-signature", signature);
    dropdown.querySelector("[data-ms-model-list]")?.remove();
    nativeItems(dropdown).forEach((item) => item.classList.add("ms-model-native"));
    dropdown.appendChild(buildList(dropdown, base));
  }

  /* ---------- 云雾节点下拉：注入「已启用模型」段 ----------
     与第三方一致**隐藏原生 4 预设**，只列该卡**已启用**的图片模型（勾选≠启用，与设置页一致、所见即所启）；
     点选＝点同家族预设（定端点，隐藏不影响 click）+ 写云雾卡「模型名」框（定模型），
     复用 rewriteYunwuImage 就地改写，与设置页框同一字段。
     常驻「跟随内置预设映射」行＝清框回内置映射（尺寸感知），是唯一的回退入口。 */

  function yunwuCatalogModels() {
    // 只列已启用（曾列全部 catalog，用户要求改回与启用集一致）。
    try {
      const choices = window.__MS_API_PROFILES_PATCH__?.modelChoices?.(VENDOR_ID);
      if (choices?.selected?.length) return choices.selected;
    } catch { /* 走兜底 */ }
    const profile = activeProfile();
    if (!profile?.builtin || !Array.isArray(profile.selectedModels)) return [];
    const disabled = new Set(
      (Array.isArray(profile.disabledModels) ? profile.disabledModels : []).map((m) => String(m || "").trim()),
    );
    return profile.selectedModels.filter((m) => !disabled.has(String(m || "").trim()));
  }

  function buildYunwuList(dropdown) {
    const models = yunwuCatalogModels();
    const box = yunwuImageModel();
    const wrap = document.createElement("div");
    wrap.className = "ms-model-list";
    wrap.setAttribute("data-ms-model-list", "1");

    const items = nativeItems(dropdown);
    // 框值是全局的，节点预设是每节点的：家族不符时 rewriteYunwuImage 会跳过改写，
    // 表头必须说实话，不能挂着「已指定模型」误导成全局生效（实测踩中：新节点默认香蕉家族，
    // 框里却是 gpt 家族名，实际仍按内置映射出图）。
    const activePreset = items.find((item) => item.classList.contains("active"));
    const nodeFamily = activePreset ? (/gpt/i.test(labelOf(activePreset)) ? "gpt" : "banana") : "";
    const header = document.createElement("div");
    header.className = "ms-model-list__header";
    if (box) {
      header.textContent = !nodeFamily || familyOf(box) === nodeFamily
        ? `已指定模型 · ${box}`
        : `已指定 ${box}（与当前预设家族不符，本节点仍按内置映射）`;
    } else {
      header.textContent = "云雾已启用模型（点选后按此模型出图）";
    }
    wrap.appendChild(header);

    for (const model of models) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `action-panel__dropdown-item ms-model-item${model === box ? " active" : ""}`;
      button.innerHTML = `<svg class="ms-model-item__icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"></rect><circle cx="8.6" cy="8.6" r="1.6"></circle><path d="M20.4 15.4 15 10 5.6 20.4"></path></svg><div class="action-panel__model-info"><span class="name"></span></div>`;
      button.querySelector(".name").textContent = withPrice(activeBase(), model);
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        // 先点同家族原生预设定端点（家族不符会被跨家族守卫挡掉），再写框定模型。
        // 合成点击期间挂 suppress，防「点预设清框」捕获监听把它当用户显式清框。
        const preset = presetOfFamily(items, familyOf(model));
        if (preset) {
          suppressPresetClear = true;
          try { preset.click(); } finally { suppressPresetClear = false; }
        }
        window.__MS_API_PROFILES_PATCH__?.setImageModel?.(VENDOR_ID, model);
        window.setTimeout(() => {
          patchTrigger();
          queueRender();
        }, 0);
      });
      wrap.appendChild(button);
    }

    // 常驻回退行：预设已隐藏，这是回到「按内置预设+尺寸映射」的唯一入口
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = `action-panel__dropdown-item ms-model-item${box ? "" : " active"}`;
    clear.innerHTML = `<svg class="ms-model-item__icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"></rect><circle cx="8.6" cy="8.6" r="1.6"></circle><path d="M20.4 15.4 15 10 5.6 20.4"></path></svg><div class="action-panel__model-info"><span class="name"></span></div>`;
    clear.querySelector(".name").textContent = "跟随内置预设映射（按尺寸自动选）";
    clear.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      window.__MS_API_PROFILES_PATCH__?.setImageModel?.(VENDOR_ID, "");
      window.setTimeout(() => {
        patchTrigger();
        queueRender();
      }, 0);
    });
    wrap.appendChild(clear);

    if (!models.length) {
      const note = document.createElement("div");
      note.className = "ms-model-list__empty";
      note.textContent = "云雾还没有启用模型。到「图片API来源设置」拉取、勾选并启用后即可在这里选。";
      wrap.appendChild(note);
    }
    return wrap;
  }

  function enhanceYunwuDropdown(dropdown) {
    if (!modelSelectOf(dropdown)) return;
    // 隐藏原生 4 预设（与第三方同法）；点行时仍程序化 click 它们定端点，隐藏不影响。
    // 必须在签名早退**之前**加类：queueRender 每轮会先全局剥 .ms-model-native（切回云雾时
    // 清 grsai 残留），签名没变就早退的话预设会闪回可见——实测踩过。
    nativeItems(dropdown).forEach((item) => item.classList.add("ms-model-native"));
    const models = yunwuCatalogModels();
    const signature = ["yunwu", models.join(","), yunwuImageModel()].join("|");
    if (dropdown.getAttribute("data-ms-model-signature") === signature) return;
    dropdown.setAttribute("data-ms-model-signature", signature);
    dropdown.querySelector("[data-ms-model-list]")?.remove();
    dropdown.appendChild(buildYunwuList(dropdown));
  }

  // 点原生预设＝显式回到内置映射：清掉云雾框（点我们注入的行不算）。
  // 注入行内部会先 preset.click() 定端点，用 suppress 标志防这次合成点击误清框。
  let suppressPresetClear = false;

  document.addEventListener(
    "click",
    (event) => {
      if (suppressPresetClear) return;
      if (isRemotePlatform(activeBase())) return;
      if (!yunwuImageModel()) return;
      const item = event.target?.closest?.(".action-panel__dropdown-item");
      if (!item || item.closest("[data-ms-model-list]")) return;
      if (!item.closest(".action-panel--image")) return;
      window.__MS_API_PROFILES_PATCH__?.setImageModel?.(VENDOR_ID, "");
    },
    true,
  );

  function restoreTriggerLabel(select) {
    const span = [...select.children].find((node) => node.tagName === "SPAN");
    if (!span) return;
    if (!span.dataset.msNativeLabel) span.dataset.msNativeLabel = span.textContent;
    const dropdown = select.querySelector(".action-panel__dropdown--model");
    const activeNative = dropdown
      ? nativeItems(dropdown).find((item) => item.classList.contains("active"))
      : null;
    const nativeLabel = activeNative ? labelOf(activeNative) : span.dataset.msNativeLabel;
    if (nativeLabel && span.textContent !== nativeLabel) span.textContent = nativeLabel;
  }

  function restoreNativeTriggerLabels() {
    document
      .querySelectorAll(".action-panel--image .action-panel__left > .action-panel__model-select")
      .forEach((select) => {
        const left = select.closest(".action-panel__left");
        if (!left || left.querySelector(".action-panel__model-select") !== select) return;
        restoreTriggerLabel(select);
      });
  }

  function nativeLabelOf(select) {
    const span = [...select.children].find((node) => node.tagName === "SPAN");
    if (span && !span.dataset.msNativeLabel) span.dataset.msNativeLabel = span.textContent;
    const dropdown = select.querySelector(".action-panel__dropdown--model");
    const activeNative = dropdown
      ? nativeItems(dropdown).find((item) => item.classList.contains("active"))
      : null;
    return activeNative ? labelOf(activeNative) : span?.dataset.msNativeLabel || "";
  }

  function patchTrigger() {
    const base = activeBase();
    const remote = isRemotePlatform(base);
    const models = remote ? selectedModelsForActiveProfile() : [];
    if (remote) clearStaleChoices(models);
    const chosen = remote ? chosenModelFor(models) : "";
    // 云雾：框有值时，仅当框值家族与该节点预设家族一致才改写标签（=实发），否则还原原生预设
    const yunwuModel = remote ? "" : yunwuImageModel();
    const yunwuFamily = yunwuModel ? (isGptImageName(yunwuModel) ? "gpt" : "banana") : "";
    document.querySelectorAll(".action-panel--image .action-panel__left > .action-panel__model-select").forEach((select) => {
      const left = select.closest(".action-panel__left");
      if (!left || left.querySelector(".action-panel__model-select") !== select) return;
      const span = [...select.children].find((node) => node.tagName === "SPAN");
      if (!span) return;
      if (!remote) {
        if (yunwuModel) {
          const presetFamily = /gpt/i.test(nativeLabelOf(select)) ? "gpt" : "banana";
          if (presetFamily === yunwuFamily) {
            if (span.textContent !== yunwuModel) span.textContent = yunwuModel;
            return;
          }
        }
        restoreTriggerLabel(select);
        return;
      }
      if (!chosen) {
        restoreTriggerLabel(select);
        return;
      }
      if (span.textContent !== chosen) span.textContent = chosen;
    });
  }

  function queueRender() {
    if (state.renderQueued) return;
    state.renderQueued = true;
    window.setTimeout(() => {
      state.renderQueued = false;
      const base = activeBase();
      if (!isRemotePlatform(base)) {
        document.querySelectorAll(".ms-model-native").forEach((node) => node.classList.remove("ms-model-native"));
        // 云雾：保留原生 4 预设，下方追加「全部模型」段；标签走 patchTrigger 云雾分支
        document.querySelectorAll(".action-panel--image .action-panel__dropdown--model").forEach((dropdown) => {
          enhanceYunwuDropdown(dropdown);
        });
        patchTrigger();
        return;
      }
      document.querySelectorAll(".action-panel--image .action-panel__dropdown--model").forEach((dropdown) => {
        enhanceDropdown(dropdown, base);
      });
      patchTrigger();
    }, 0);
  }

  function installStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .ms-model-native { display: none !important; }
      .ms-model-list {
        display: flex;
        flex-direction: column;
        gap: 3px;
        max-height: 280px;
        overflow-y: auto;
        padding: 4px 0;
      }
      .ms-model-list__header {
        padding: 6px 12px 8px;
        font-size: 11px;
        color: var(--text-tertiary, #8a8a8a);
        border-bottom: 1px solid var(--node-border, rgba(0,0,0,0.08));
        margin-bottom: 4px;
        position: sticky;
        top: 0;
        background: inherit;
      }
      /* 用 svg 而不是 span：bundle 里 .inspector .action-panel__model-select span
         带 flex:1，span 会被拉成一条很长的色块。 */
      .ms-model-item__icon {
        width: 14px;
        height: 14px;
        flex: 0 0 auto;
        display: block;
        opacity: 0;
      }
      .ms-model-item.active .ms-model-item__icon { opacity: 1; }
      .ms-model-item .name {
        font-size: 12px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .ms-model-item .action-panel__model-info { min-width: 0; }
      /* 「（0.14元/次 · 1K/2K/4K）」比裸价长，bundle 的 260px 会折行——图片节点下拉加宽 */
      .action-panel--image .action-panel__dropdown--model { width: 320px; max-width: calc(100vw - 32px); }
      /* 行间细线分界（用户：模型之间没有明显分界）。行有 14px 圆角，border-top 会在角上弯，
         改用行首发丝的绝对定位横线（bundle 未占用这些行的 ::before）；左右内缩避开圆角。 */
      .ms-model-item + .ms-model-item { position: relative; }
      .ms-model-item + .ms-model-item::before {
        content: "";
        position: absolute;
        top: -2px;
        left: 12px;
        right: 12px;
        height: 1px;
        background: var(--node-border, rgba(128, 128, 128, 0.22));
      }
      .ms-model-list__error {
        padding: 6px 12px;
        font-size: 11px;
        color: #b42318;
      }
      .ms-model-list__empty {
        padding: 10px 12px;
        color: var(--text-tertiary, #8a8a8a);
        font-size: 11px;
        line-height: 1.6;
      }
    `;
    document.head.appendChild(style);
  }

  function initialLoad() {
    if (!isRemotePlatform(activeBase())) return;
    installStyles();
    persistNormalizedBase();
    queueRender();
  }

  function init() {
    loadChoice();
    installStyles();
    persistNormalizedBase();
    initialLoad();

    const observer = new MutationObserver(() => queueRender());
    observer.observe(document.body, { childList: true, subtree: true });

    // Re-sync when the profile manager changes the active API.
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function patchedSetItem(key, value) {
      const result = originalSetItem.call(this, key, value);
      if (this === window.localStorage && (key === PROFILES_KEY || key === SETTINGS_KEY)) {
        window.setTimeout(() => {
          loadChoice();
          persistNormalizedBase();
          queueRender();
        }, 0);
      }
      return result;
    };

    window.addEventListener("storage", (event) => {
      if (![PROFILES_KEY, SETTINGS_KEY, CHOICE_KEY].includes(event.key)) return;
      loadChoice();
      persistNormalizedBase();
      queueRender();
    });
  }


  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
