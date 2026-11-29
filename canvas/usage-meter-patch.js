(() => {
  "use strict";

  // 用量统计（usage-meter-patch.js）：包装 window.fetch 于**最内层**（index/settings 里排在
  // 所有 API 补丁**之前**加载，后续补丁的 innerFetch/originalFetch 都链到本包装，
  // 因此看到的是各补丁改写后的最终 URL+body，按真正发送的模型计数；
  // model-patch 对 grsai 重建请求用的 originalFetch 也捕获自这里，同样计数准确）。
  // 只记计费类端点（生图/生视频提交/配音/文本 chat），轮询与任务查询一律不记。
  // 存储：localStorage["manshiguang:canvas-usage"]＝{ "YYYY-MM-DD": { "域|模型": {ok,fail} } }，
  // 保留 90 天。价格只有云雾图片 4 预设（bundle 写死于 label），其余域只给次数、不编价格。

  const KEY = "manshiguang:canvas-usage";
  const STYLE_ID = "ms-usage-style";
  const TAB_ID = "ms-usage-tab-btn";
  const SECTION_ID = "ms-usage-section";
  const VIEW_CLASS = "ms-usage-view";
  const RETENTION_DAYS = 90;

  const PRICES = [
    { re: /gemini-3-pro-image-preview/i, unit: 0.16, label: "元/张" },
    { re: /gemini-3\.1-flash-image/i, unit: 0.082, label: "元/张" },
    { re: /gpt-image-2\.5-sunburst-c/i, unit: 0.15, label: "元/张" },
    { re: /gpt-image-2-c/i, unit: 0.11, label: "元/次" },
  ];

  const escapeHtml = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const todayKey = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  function readUsage() {
    try {
      const raw = localStorage.getItem(KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function pruneUsage(usage) {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - RETENTION_DAYS);
    const cutKey = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, "0")}-${String(cutoff.getDate()).padStart(2, "0")}`;
    Object.keys(usage).forEach((day) => {
      if (day < cutKey) delete usage[day];
    });
    return usage;
  }

  function record(domain, model, ok) {
    try {
      const usage = pruneUsage(readUsage());
      const day = (usage[todayKey()] = usage[todayKey()] || {});
      const bucket = day[`${domain}|${model}`] = day[`${domain}|${model}`] || { ok: 0, fail: 0 };
      if (ok) bucket.ok += 1;
      else bucket.fail += 1;
      localStorage.setItem(KEY, JSON.stringify(usage));
      if (active) renderSection();
    } catch { /* 存储不可用就静默丢计数，绝不影响请求本身 */ }
  }

  // 返回 {domain, model} 或 null（非计费请求/轮询）
  function classify(url, init) {
    const path = String(url || "").split("?")[0];
    const method = String(init?.method || "GET").toUpperCase();
    if (method !== "POST") return null;
    // 转发代理里藏真地址：/__textapi/proxy?url=…
    let real = url;
    const prox = /[?&]url=([^&]+)/.exec(String(url || ""));
    if (prox) { try { real = decodeURIComponent(prox[1]); } catch { /* 原样 */ } }
    const rpath = String(real || "").split("?")[0];
    const body = init?.body;

    if (/\/v1\/images\/(generations|edits)$/i.test(rpath)) return { domain: "图片", model: bodyModel(body) };
    if (/\/v1\/draw\/(nano-banana|completions)$/i.test(rpath)) return { domain: "图片", model: bodyModel(body) };
    if (/\/v1beta\/models\/([^/]+):generateContent$/i.test(rpath)) {
      const m = /\/v1beta\/models\/([^/:]+):generateContent$/i.exec(rpath);
      const name = m ? decodeURIComponent(m[1]) : "";
      if (/tts/i.test(name)) return { domain: "语音", model: name };
      return { domain: "图片", model: name };
    }
    if (/\/v2\/videos\/generations$/i.test(rpath) || /\/v1\/video\/generations$/i.test(rpath) || /\/v1\/videos$/i.test(rpath)) {
      return { domain: "视频", model: bodyModel(body) };
    }
    if (/\/t2a_v2$/i.test(rpath)) return { domain: "语音", model: bodyModel(body) };
    if (/\/v1\/audio\/speech$/i.test(rpath)) return { domain: "语音", model: bodyModel(body) };
    if (/\/chat\/completions$/i.test(rpath)) {
      // 排除轮询/任务查询与图片视频名；视频 SSE 带 video_length
      const text = typeof body === "string" ? body : "";
      if (/video_length/i.test(text)) return { domain: "视频", model: bodyModel(body) };
      const name = bodyModel(body);
      if (/image|banana|video|kling|sora|veo|seedance|embedding/i.test(name)) return null;
      return { domain: "文本", model: name };
    }
    return null; // 轮询、任务查询、object_info、上传等一律不计
  }

  // 计费请求的模型名：JSON 字符串取 .model；FormData 取 model 字段；都不中记「(未知模型)」仍计次数
  function bodyModel(body) {
    if (body && typeof FormData !== "undefined" && body instanceof FormData) {
      const v = body.get("model");
      return String(v || "").trim() || "(未知模型)";
    }
    if (typeof body !== "string" || !body) return "(未知模型)";
    try {
      const parsed = JSON.parse(body);
      return String(parsed?.model || "").trim() || "(未知模型)";
    } catch {
      const m = /(?:^|&)model=([^&]*)/.exec(body); // urlencoded 字符串形态
      return m ? decodeURIComponent(m[1]) : "(未知模型)";
    }
  }

  function costOf(model, count) {
    const hit = PRICES.find((p) => p.re.test(model));
    return hit ? hit.unit * count : null;
  }

  /* ---------- fetch 包装（最外层） ---------- */

  const innerFetch = window.fetch.bind(window);
  window.fetch = async function usageFetch(input, init) {
    const url = typeof input === "string" ? input : input?.url || "";
    let hit = null;
    try {
      hit = classify(url, init);
    } catch { /* 判定失败不影响请求 */ }
    const response = await innerFetch(input, init);
    if (hit && hit.model !== undefined) {
      record(hit.domain, hit.model || "(未知模型)", response.ok);
    }
    return response;
  };

  /* ---------- 设置页分区 UI（机制复刻 text-api-patch） ---------- */

  let section = null;
  let tabButton = null;
  let active = false;
  let range = "7"; // today | 7 | 30 | all

  function installStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .settings-modal__body.${VIEW_CLASS} > *:not(#${SECTION_ID}) { display: none !important; }
      #${SECTION_ID} { display: none; }
      .settings-modal__body.${VIEW_CLASS} > #${SECTION_ID} { display: flex !important; }
      .ms-usage__body { display: flex; flex-direction: column; gap: 14px; }
      .ms-usage__toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .ms-usage__range { height: 30px; padding: 0 14px; border: 1px solid #d8c9bb; border-radius: 999px; background: #fff; color: #6d5e52; font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
      .ms-usage__range.is-active { border-color: #ff6a1a; background: #fff4ec; color: #d9530d; }
      .ms-usage__reset { margin-left: auto; height: 30px; padding: 0 14px; border: 1px solid #b4231855; border-radius: 999px; background: #fff; color: #b42318; font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
      .ms-usage__table { width: 100%; border-collapse: collapse; font-size: 13px; }
      .ms-usage__table th { padding: 8px 10px; text-align: left; color: #5f5146; font-size: 12px; font-weight: 600; border-bottom: 1px solid #8f7c6829; }
      .ms-usage__table td { padding: 8px 10px; border-bottom: 1px solid #8f7c6814; color: #2f251c; }
      .ms-usage__table td.num { text-align: right; font-variant-numeric: tabular-nums; }
      .ms-usage__table td.model { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
      .ms-usage__table .fail { color: #b42318; }
      .ms-usage__table .cost { color: #217a50; }
      .ms-usage__domain { padding: 2px 8px; border-radius: 999px; background: #8f7c6814; color: #8d7868; font-size: 11px; }
      .ms-usage__empty { padding: 18px; border-radius: 14px; background: #ffffff8f; color: #8d7868; font-size: 12px; line-height: 1.7; }
      .ms-usage__footnote { margin: 0; padding: 0 4px; color: #8d7868; font-size: 11px; line-height: 1.7; }
    `;
    document.head.appendChild(style);
  }

  function rangeDays() {
    if (range === "today") return 1;
    if (range === "7") return 7;
    if (range === "30") return 30;
    return Infinity;
  }

  // 按真实日期过滤（不是「最近 N 个有记录的键」）：今天没数据就不该显示昨天的
  function dayKeysWithin(limit) {
    const usage = readUsage();
    const days = Object.keys(usage).sort().reverse();
    if (!Number.isFinite(limit)) return days;
    const start = new Date();
    start.setDate(start.getDate() - (limit - 1));
    const from = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`;
    return days.filter((day) => day >= from);
  }

  function aggregate() {
    const usage = readUsage();
    const picked = dayKeysWithin(rangeDays());
    const map = new Map(); // "域|模型" -> {domain,model,ok,fail}
    picked.forEach((day) => {
      Object.entries(usage[day] || {}).forEach(([key, bucket]) => {
        const idx = key.indexOf("|");
        const domain = key.slice(0, idx);
        const model = key.slice(idx + 1);
        const row = map.get(key) || { domain, model, ok: 0, fail: 0 };
        row.ok += Number(bucket?.ok) || 0;
        row.fail += Number(bucket?.fail) || 0;
        map.set(key, row);
      });
    });
    return [...map.values()].sort((a, b) => (b.ok + b.fail) - (a.ok + a.fail) || a.model.localeCompare(b.model));
  }

  function renderSection() {
    installStyles();
    const body = document.querySelector(".settings-modal__body");
    if (!body) return;
    if (!section || !section.isConnected) {
      section = document.getElementById(SECTION_ID) || document.createElement("section");
      section.id = SECTION_ID;
    }
    section.className = "settings-section";
    const rows = aggregate();
    let totalCost = 0;
    const trs = rows.map((row) => {
      const cost = costOf(row.model, row.ok);
      if (cost != null) totalCost += cost;
      return `
        <tr>
          <td><span class="ms-usage__domain">${escapeHtml(row.domain)}</span></td>
          <td class="model" title="${escapeHtml(row.model)}">${escapeHtml(row.model)}</td>
          <td class="num">${row.ok}</td>
          <td class="num${row.fail ? " fail" : ""}">${row.fail}</td>
          <td class="num cost">${cost == null ? "—" : `≈${cost.toFixed(3)} 元`}</td>
        </tr>`;
    }).join("");
    const ranges = [["today", "今天"], ["7", "近 7 天"], ["30", "近 30 天"], ["all", "全部（90 天）"]];
    section.innerHTML = `
      <div class="settings-section__header">
        <h3>用量统计</h3>
        <p>按真正发送的请求统计各模型调用次数（成功/失败）。只统计计费类请求，轮询与任务查询不计数。</p>
      </div>
      <div class="ms-usage__body">
        <div class="ms-usage__toolbar">
          ${ranges.map(([id, label]) => `<button type="button" class="ms-usage__range${range === id ? " is-active" : ""}" data-ms-usage-range="${id}">${label}</button>`).join("")}
          <button type="button" class="ms-usage__reset" data-ms-usage="reset">清空记录</button>
        </div>
        ${rows.length
          ? `<table class="ms-usage__table">
              <thead><tr><th>域</th><th>模型</th><th style="text-align:right">成功</th><th style="text-align:right">失败</th><th style="text-align:right">估算花费</th></tr></thead>
              <tbody>${trs}</tbody>
            </table>
            <p class="ms-usage__footnote">估算花费只含云雾图片 4 个已知单价的模型（香蕉pro 0.16 元/张、香蕉2 0.082 元/张、gpt2.5 0.15 元/张、gpt2 0.11 元/次），合计 <strong class="cost">≈${totalCost.toFixed(3)} 元</strong>；其余模型上游接口不返回价格，只给次数（「—」），不编价目表。</p>`
          : `<div class="ms-usage__empty">该时间段还没有计数。用画布生成一次（文本/图片/视频/语音）后回来刷新。</div>`}
        <p class="ms-usage__footnote">计数存在本浏览器 localStorage["${KEY}"]，按天保留 ${RETENTION_DAYS} 天；换浏览器/清缓存即丢。第三方(grsai)图片由补丁重建发送，可能按改写前的模型名计数。</p>
      </div>
    `;
    if (section.parentElement !== body || body.lastElementChild !== section) body.appendChild(section);
  }

  function mountTabButton() {
    const nav = document.querySelector(".settings-sidebar__nav");
    if (!nav) return false;
    if (tabButton && tabButton.isConnected) return true;
    const existing = document.getElementById(TAB_ID);
    if (existing && existing.parentElement === nav) {
      tabButton = existing;
      return true;
    }
    const comfy = [...nav.querySelectorAll(".settings-sidebar__item")].find((item) =>
      /ComfyUI设置/.test(item.textContent || ""),
    );
    const button = document.createElement("button");
    button.type = "button";
    button.id = TAB_ID;
    button.className = "settings-sidebar__item";
    button.innerHTML = '<span class="ms-usage-tab-icon" aria-hidden="true">📊</span><span>用量统计</span>';
    if (comfy && comfy.nextSibling) nav.insertBefore(button, comfy.nextSibling);
    else if (comfy) nav.appendChild(button);
    else nav.appendChild(button);
    tabButton = button;
    return true;
  }

  function activate() {
    const body = document.querySelector(".settings-modal__body");
    if (!body) return false;
    if (!mountTabButton()) return false;
    active = true;
    document.querySelectorAll(".settings-sidebar__nav .settings-sidebar__item").forEach((item) => item.classList.remove("is-active"));
    tabButton.classList.add("is-active");
    renderSection();
    body.classList.add(VIEW_CLASS);
    body.scrollTop = 0;
    return true;
  }

  function deactivate() {
    active = false;
    document.querySelector(".settings-modal__body")?.classList.remove(VIEW_CLASS);
    tabButton?.classList.remove("is-active");
    section?.remove();
  }

  document.addEventListener("click", (event) => {
    const navItem = event.target?.closest?.(".settings-sidebar__item");
    if (navItem) {
      if (navItem.id === TAB_ID) {
        event.preventDefault();
        event.stopPropagation();
        activate();
      } else if (active) {
        deactivate();
      }
      return;
    }
    if (!section || !section.contains(event.target)) return;
    const rangeBtn = event.target?.closest?.("[data-ms-usage-range]");
    if (rangeBtn) {
      range = rangeBtn.dataset.msUsageRange;
      renderSection();
      return;
    }
    if (event.target?.closest?.('[data-ms-usage="reset"]')) {
      if (window.confirm("确认清空全部用量计数？不影响任何配置。")) {
        try { localStorage.removeItem(KEY); } catch { /* ignore */ }
        renderSection();
      }
    }
  }, true);

  window.__MS_USAGE__ = {
    version: "20261129-1",
    read: readUsage,
    aggregate,
  };
})();
