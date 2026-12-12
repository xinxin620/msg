// 「任务与成片」纯逻辑层：按项目/集扫描产出，算四列完成度。
// 不碰 DOM、不依赖全局：fs 吃 __MS_STORY_FS__ 的形状、render 吃 __MS_STORY_RENDER__ 的形状，
// Node 里塞假对象即可测（见 _scratch/tasks-data.test.js）。
(() => {
  "use strict";

  // 与 story.js:280 同一份权威清单（值改动要回看原处）。
  const EP_FILE_NAMES = ["原文.md", "剧本.md", "视觉设定.md", "资产生图提示词.md", "H3分镜.md"];
  // 01/02 文本产出（剧本列按这 4 个 .md 在位比计）；H3分镜.md 单列给「分镜」列。
  const SCRIPT_FILE_NAMES = ["原文.md", "剧本.md", "视觉设定.md", "资产生图提示词.md"];
  const ASSETS_DIR = "assets"; // story.js:2845
  const VIDEOS_DIR = "videos"; // story.js:4814
  const isEpisodeName = (name) => /^EP\d+/i.test(String(name || ""));

  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  // 口径同 story.js latestAdopted/adoptedMap：ID 精确匹配文件名、(-N) 版本后缀、图片扩展名白名单。
  const IMG_EXT = "(png|jpe?g|webp|gif)";
  const VID_EXT = "(mp4|webm|mov|m4v|mkv)";
  const imgRe = (id) => new RegExp(`^${escapeRegExp(id)}(-\\d+)?\\.${IMG_EXT}$`, "i");
  const vidRe = (id) => new RegExp(`^${escapeRegExp(id)}(-\\d+)?\\.${VID_EXT}$`, "i");

  // 单集扫描：只读，任何子步骤失败退化成「少计一项」，绝不抛出废整集。
  async function scanEpisode(fs, render, token, epName) {
    const detail = await fs.listDirDetail(token, `剧集/${epName}`, EP_FILE_NAMES);
    const present = new Set(detail.files.map((f) => f.name));
    const has = (n) => present.has(n);

    const scriptDone = SCRIPT_FILE_NAMES.filter(has).length;

    let units = 0, missingPrompt = 0, truncated = 0, unitIds = [], unitTitles = {};
    if (has("H3分镜.md")) {
      try {
        const { text } = await fs.readText(token, `剧集/${epName}/H3分镜.md`);
        const parsed = render.parseH3(text);
        units = parsed.stats.units;
        missingPrompt = parsed.stats.missingPrompt;
        truncated = (parsed.stats.truncated || []).length;
        unitIds = parsed.units.map((u) => u.id);
        parsed.units.forEach((u) => { if (u.id && u.title) unitTitles[u.id] = u.title; });
      } catch (_) { /* 读/解析失败：分镜列按 0 单元，不废整集 */ }
    }

    let assetIds = [], assetNames = {};
    if (has("资产生图提示词.md")) {
      try {
        const { text } = await fs.readText(token, `剧集/${epName}/资产生图提示词.md`);
        const items = render.parseAssetPrompts(text).items;
        assetIds = items.map((i) => i.id);
        items.forEach((i) => { if (i.id && i.name) assetNames[i.id] = i.name; });
      } catch (_) { /* 退化成无 ID */ }
    }

    let assetFiles = [];
    try { assetFiles = (await fs.listDir(token, `剧集/${epName}/${ASSETS_DIR}`)).files.map((f) => f.name); } catch (_) { /* 目录不存在＝0 图 */ }
    const assetHit = assetIds.filter((id) => assetFiles.some((n) => imgRe(id).test(n))).length;

    // 成片＝videos/（出片）+ videos/manual/（手动出片）并集；口径同 story.videosDir。
    let videoFiles = [];
    for (const manual of [false, true]) {
      try {
        const dir = `剧集/${epName}/${VIDEOS_DIR}${manual ? "/manual" : ""}`;
        (await fs.listDir(token, dir)).files.forEach((f) => videoFiles.push({ name: f.name, manual }));
      } catch (_) { /* 目录不存在＝无片 */ }
    }
    const videoHit = unitIds.filter((id) => videoFiles.some((v) => vidRe(id).test(v.name))).length;

    return {
      name: epName,
      scriptDone, scriptTotal: SCRIPT_FILE_NAMES.length,
      boardReady: has("H3分镜.md"), units, missingPrompt, truncated, unitIds, unitTitles,
      assetTotal: assetIds.length, assetHit, assetIds, assetNames, assetFiles,
      videoTotal: unitIds.length, videoHit, videoFiles,
    };
  }

  // 纯函数：一集扫描结果 → 四列完成度（供视图渲染色块/进度，也供测试断言）。
  function judgeEpisode(ep) {
    const boardWarn = ep.missingPrompt > 0 || ep.truncated > 0;
    const columns = [
      { key: "script", label: "剧本", done: ep.scriptDone, total: ep.scriptTotal, warn: false },
      { key: "board", label: "分镜", done: ep.boardReady && ep.units > 0 ? 1 : 0, total: 1, warn: boardWarn, note: boardWarn ? `缺正文 ${ep.missingPrompt}·截断 ${ep.truncated}` : (ep.units ? `${ep.units} 单元` : "") },
      { key: "assets", label: "资产图", done: ep.assetHit, total: ep.assetTotal, warn: false },
      { key: "video", label: "成片", done: ep.videoHit, total: ep.videoTotal, warn: false },
    ];
    const allDone = columns.every((c) => c.total === 0 || c.done >= c.total);
    return { columns, allDone };
  }

  // 项目级聚合：四列 done/total 合计 + 集数/齐集数 + 待产物数（统计条与管道徽标共用）。
  function projectStats(p) {
    const judged = (p.episodes || []).map(judgeEpisode);
    const cols = {};
    ["script", "board", "assets", "video"].forEach((k, i) => {
      let done = 0, total = 0;
      judged.forEach((j) => { done += j.columns[i].done; total += j.columns[i].total; });
      cols[k] = { done, total };
    });
    return {
      eps: judged.length,
      doneEps: judged.filter((j) => j.allDone).length,
      assetMiss: Math.max(0, cols.assets.total - cols.assets.done),
      videoMiss: Math.max(0, cols.video.total - cols.video.done),
      cols,
    };
  }

  // 单项目扫描：先 hasPermission 过滤（未授权绝不调 listDir，避免 iframe 里静默弹框/抛错）。
  async function scanProject(fs, render, project, opts) {
    const timeoutMs = (opts && opts.timeoutMs) || 8000;
    const result = { token: project.token, name: project.name, episodes: [], noAuth: false, error: "" };
    let timer = null;
    const guard = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("扫描超时，点「刷新」重试")), timeoutMs);
    });
    try {
      await Promise.race([ (async () => {
        if (!(await fs.hasPermission(project.token))) { result.noAuth = true; return; }
        let root;
        try {
          root = await fs.listDir(project.token, "剧集");
        } catch (e) {
          if (e && e.name === "NotFoundError") return; // 新授权空目录：0 集，不算错
          throw e;
        }
        const eps = root.dirs.filter((d) => isEpisodeName(d.name)).map((d) => d.name);
        const list = await Promise.all(eps.map(async (ep) => {
          try { return await scanEpisode(fs, render, project.token, ep); }
          catch (_) { return null; } // 单集失败只少计一集
        }));
        result.episodes = list.filter(Boolean);
      })(), guard ]);
    } catch (e) {
      result.error = (e && e.message) || String(e);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return result;
  }

  // 全部项目扫描（项目间并行，各自带超时/降级）。
  async function scanAll(fs, render, opts) {
    const projects = await fs.listProjects();
    return Promise.all((projects || []).map((p) => scanProject(fs, render, p, opts)));
  }

  /* ---- 产物弹层用：路径 + ID→文件分组（纯函数，可测） ---- */
  const assetDir = (epName) => `剧集/${epName}/${ASSETS_DIR}`;
  const videoDir = (epName, manual) => `剧集/${epName}/${VIDEOS_DIR}${manual ? "/manual" : ""}`;
  // 按 ID 分组文件名：同 story 口径（ID 精确 + (-N) 版本后缀），组内按 -N 升序，无后缀视作 1。
  function groupById(ids, names, re) {
    const num = (n) => { const m = /-(\d+)\./.exec(n); return m ? Number(m[1]) : 1; };
    const out = {};
    (ids || []).forEach((id) => {
      const hit = (names || []).filter((n) => re(id).test(n)).sort((a, b) => num(a) - num(b) || a.localeCompare(b));
      if (hit.length) out[id] = hit;
    });
    return out;
  }
  const groupAssets = (ep) => groupById(ep.assetIds || [], ep.assetFiles || [], imgRe);
  // 成片：出片 + 手动片分开分组（视图据此标「手动」）。
  function groupVideos(ep) {
    const files = ep.videoFiles || [];
    return {
      auto: groupById(ep.unitIds || [], files.filter((f) => !f.manual).map((f) => f.name), vidRe),
      manual: groupById(ep.unitIds || [], files.filter((f) => f.manual).map((f) => f.name), vidRe),
    };
  }

  const api = {
    EP_FILE_NAMES, SCRIPT_FILE_NAMES, ASSETS_DIR, VIDEOS_DIR,
    isEpisodeName, imgRe, vidRe, scanEpisode, judgeEpisode, projectStats, scanProject, scanAll,
    assetDir, videoDir, groupById, groupAssets, groupVideos,
  };
  if (typeof window !== "undefined") window.__MS_TASKS_DATA__ = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
