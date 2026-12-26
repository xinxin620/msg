// 素材管理 · FSA 源扫描层（剧情导演台 / 数字人视频 / 图片工坊 / 音色库）。
// 依赖 story-fs.js（__MS_STORY_FS__，顶层窗口直连 IndexedDB 句柄，与导演台/motion 页同源共享授权）。
// 扫描只读（listProjects/hasPermission/listDir/listDirDetail/readBlob）；写只限两处：
// uploadToProject 落项目根「上传/」、trashMove 复制进项目根「.trash/」再删原件（可找回），绝不碰流水线目录。
// 目录约定改动要回看 story.js（剧集/EPxxx/{assets,videos,videos/manual}）与
// motion-data.js 头注释（数字人/<作品>/{audio,drive,videos}）。
(() => {
  "use strict";

  const UPLOAD_DIR = "上传"; // 项目根手动上传区（两源共享）
  const IMG_EXT = /\.(png|jpe?g|webp|gif|avif)$/i;
  const VID_EXT = /\.(mp4|webm|mov|m4v|mkv)$/i;
  const AUD_EXT = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac)$/i;

  const kindOf = (name) =>
    IMG_EXT.test(name) ? "image" : VID_EXT.test(name) ? "video" : AUD_EXT.test(name) ? "audio" : "other";

  const FS = () => {
    const fs = window.__MS_STORY_FS__;
    if (!fs) throw new Error("目录授权模块未加载，请刷新页面");
    return fs;
  };
  const DATA = () => {
    const d = window.__MS_MOTION_DATA__;
    if (!d) throw new Error("数字人数据层未加载，请刷新页面");
    return d;
  };

  // 已授权项目并行扫；未授权（hasPermission 只 query 不弹窗）收进 noAuth，绝不调 listDir。
  async function eachProject(scanOne) {
    const fs = FS();
    const projects = (await fs.listProjects()) || [];
    const items = [];
    const noAuth = [];
    const errors = [];
    await Promise.all(
      projects.map(async (p) => {
        try {
          if (!(await fs.hasPermission(p.token))) { noAuth.push(p.name); return; }
          const got = await scanOne(fs, p);
          if (got && got.length) items.push(...got);
        } catch (e) {
          if (e && e.name === "NotFoundError") return; // 没建过该目录＝此源无产物
          errors.push(`${p.name}：${(e && e.message) || e}`);
        }
      }),
    );
    return { items, noAuth, errors };
  }

  function detailItems(fs, p, dir, group) {
    return fs.listDirDetail(p.token, dir).then(({ files }) =>
      files
        .filter((f) => kindOf(f.name) !== "other")
        .map((f) => ({
          source: "fsa",
          token: p.token,
          project: p.name,
          group,
          path: `${dir}/${f.name}`,
          name: f.name,
          kind: kindOf(f.name),
          size: f.size,
          mtime: Math.floor((f.lastModified || 0) / 1000), // 对齐 formatDate（秒）
        })),
    );
  }

  // 项目根「上传/」＝两源共享的手动上传区（与流水线目录隔离，不占 EP/作品结构）。
  async function uploadItems(fs, p) {
    return detailItems(fs, p, UPLOAD_DIR, `${p.name} · 上传`);
  }

  async function scanStory() {
    return eachProject(async (fs, p) => {
      const eps = (await fs.listDir(p.token, "剧集")).dirs
        .map((d) => d.name)
        .filter((n) => /^EP\d+/i.test(n));
      const out = [];
      for (const ep of eps) {
        for (const [dir, label] of [
          [`剧集/${ep}/assets`, `${ep} · 资产图`],
          [`剧集/${ep}/videos`, `${ep} · 成片`],
          [`剧集/${ep}/videos/manual`, `${ep} · 手动出片`],
        ]) {
          try { out.push(...(await detailItems(fs, p, dir, label))); }
          catch (_) { /* 目录不存在＝该集无此类产物 */ }
        }
      }
      try { out.push(...(await uploadItems(fs, p))); } catch (_) { /* 无上传目录 */ }
      return out;
    });
  }

  async function scanMotion() {
    // 数字人独立根（bridge:motion，token=mroot:）：两层「项目 → 作品」，作品落
    // 前缀层\<项目>\<作品>\（前缀层＝数字人/ 或塌陷＝根本身）；根层直挂的散作品归「未归类」。
    // 兼容旧模型：story 项目注册表里 数字人/ 子目录（webdir:/root: 卡）单层，恒带层。
    const out = [];
    const noAuth = [];
    const errors = [];
    const fs = FS();
    const SUBS = [["videos", "成片"], ["audio", "音频"], ["drive", "驱动"]];
    try {
      if (await fs.hasRoot("motion")) {
        const token = fs.rootRelToken("", "motion");
        const rec = await fs.getRootRecord("motion");
        const mdir = await fs.motionPrefixFor(token); // 塌陷（根名＝数字人）＝空
        const wp = (rel) => (mdir ? mdir + "/" : "") + rel;
        const { projects, loose } = await DATA().scanLayout(fs, token);
        // 每个作品的「相对路径 + 显示名」：项目内＝proj/work，散作品＝work（归未归类）
        const entries = [];
        for (const p of projects) for (const w of (p.works || [])) entries.push({ rel: `${p.name}/${w}`, label: w, proj: p.name });
        for (const w of loose) entries.push({ rel: w, label: w, proj: "" });
        for (const e of entries) {
          const head = e.proj ? `${e.proj} · ${e.label}` : e.label;
          for (const [sub, kind] of SUBS) {
            try { out.push(...(await detailItems(fs, { token, name: rec?.name || "数字人根" }, wp(`${e.rel}/${sub}`), `${head} · ${kind}`))); }
            catch (_) { /* 无此类目录 */ }
          }
        }
      }
    } catch (e) {
      if (!(e && e.name === "NotFoundError")) errors.push(`数字人根：${(e && e.message) || e}`);
    }
    const legacy = await eachProject(async (fsp, p) => {
      const works = (await fsp.listDir(p.token, "数字人")).dirs.map((d) => d.name);
      const items = [];
      for (const w of works) {
        for (const [sub, kind] of SUBS) {
          try { items.push(...(await detailItems(fsp, p, `数字人/${w}/${sub}`, `${w} · ${kind}`))); }
          catch (_) { /* 无此类目录 */ }
        }
      }
      return items;
    });
    return {
      items: out.concat(legacy.items),
      noAuth: legacy.noAuth,
      errors: errors.concat(legacy.errors),
    };
  }

  // 根域源（图片工坊 / 音色库）：单层根 <sub>/<产物>/<分组>/<卡id>/，无「项目」概念。
  // 分组名当 group 前缀，卡 id 收进 path（卡片 group 行已带 title=path）。
  const DOMAIN_LABELS = { workshop: "图片工坊", voices: "音色库" };
  async function scanRootDomain(domain, dirName) {
    const fs = FS();
    const items = [];
    const noAuth = [];
    const errors = [];
    const label = DOMAIN_LABELS[domain];
    try {
      // 只 query 不弹窗（同 scanMotion 的 hasRoot 口径）：重启后 prompt 态＝进 noAuth，
      // 用户在上传/刷新的手势链里 requestRootPermission 补授权。
      if (!(await fs.hasRoot(domain))) return { items, noAuth: [label], errors: [] };
      const rec = await fs.getRootRecord(domain);
      const token = fs.rootRelToken("", domain);
      const sub = await fs.effectiveSubdir(domain);
      const head = sub ? `${sub}/` : "";
      const groups = (await fs.listDir(token, `${head}${dirName}`)).dirs;
      for (const g of groups) {
        const cards = (await fs.listDir(token, `${head}${dirName}/${g.name}`)).dirs;
        for (const c of cards) {
          try {
            items.push(...(await detailItems(fs, { token, name: label }, `${head}${dirName}/${g.name}/${c.name}`, `${g.name} · ${c.name}`)));
          } catch (_) { /* 卡目录读失败跳过 */ }
        }
      }
      try { items.push(...(await rootUploadItems(fs, token, head, label))); } catch (_) { /* 无上传目录 */ }
    } catch (e) {
      if (!(e && e.name === "NotFoundError")) errors.push(`${DOMAIN_LABELS[domain]}根：${(e && e.message) || e}`);
      else if (dirName) { /* 根里还没跑过该域产物 */ }
    }
    return { items, noAuth, errors };
  }

  // 根域「上传/」：落 <sub>/上传/，与流水线目录隔离。
  async function rootUploadItems(fs, token, head, label) {
    return detailItems(fs, { token, name: label }, `${head}${UPLOAD_DIR}`, `${label} · 上传`);
  }

  const scanWorkshop = () => scanRootDomain("workshop", "出图");
  const scanVoices = () => scanRootDomain("voices", "音色");

  // 根域是否已授权且可读（上传前置检查，只 query 不弹窗）。
  const rootReady = (domain) => FS().hasRoot(domain);
  // 手势链内补根授权（重启后 prompt 态）：成功 true，写文件前调。
  const requestRoot = (domain) => FS().requestRootPermission(domain);

  // 列已授权项目（供上传目标下拉）：hasPermission 只 query 不弹窗。
  async function listAuthedProjects() {
    const fs = FS();
    const projects = (await fs.listProjects()) || [];
    const out = [];
    await Promise.all(
      projects.map(async (p) => {
        try { if (await fs.hasPermission(p.token)) out.push({ token: p.token, name: p.name }); }
        catch (_) { /* 权限查询失败＝当未授权，不进候选 */ }
      }),
    );
    out.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    return out;
  }

  // 上传到项目「上传/」：重名加 -N（对齐 server __media_upload 口径），writeBinary 自动建目录。
  async function uploadToProject(token, file) {
    const fs = FS();
    const dot = file.name.lastIndexOf(".");
    const base = dot > 0 ? file.name.slice(0, dot) : file.name;
    const ext = dot > 0 ? file.name.slice(dot) : "";
    let existing = [];
    try { existing = (await fs.listDir(token, UPLOAD_DIR)).files.map((f) => f.name); } catch (_) { /* 目录还没有 */ }
    const taken = new Set(existing);
    let name = file.name;
    for (let n = 1; taken.has(name); n += 1) name = `${base}-${n}${ext}`;
    const rel = `${UPLOAD_DIR}/${name}`;
    const info = await fs.writeBinary(token, rel, file, file.type);
    return {
      name,
      path: rel,
      size: file.size,
      mtime: Math.floor((info.lastModified || Date.now()) / 1000),
    };
  }

  // 根域上传：落 <sub>/上传/（重名加 -N，同 uploadToProject 口径）。
  async function uploadToRoot(domain, file) {
    const fs = FS();
    const token = fs.rootRelToken("", domain);
    const sub = await fs.effectiveSubdir(domain);
    const head = sub ? `${sub}/` : "";
    const rel = `${head}${UPLOAD_DIR}`;
    let existing = [];
    try { existing = (await fs.listDir(token, rel)).files.map((f) => f.name); } catch (_) { /* 目录还没有 */ }
    const taken = new Set(existing);
    const dot = file.name.lastIndexOf(".");
    const base = dot > 0 ? file.name.slice(0, dot) : file.name;
    const ext = dot > 0 ? file.name.slice(dot) : "";
    let name = file.name;
    for (let n = 1; taken.has(name); n += 1) name = `${base}-${n}${ext}`;
    const path = `${rel}/${name}`;
    const info = await fs.writeBinary(token, path, file, file.type);
    return { token, name, path, size: file.size, mtime: Math.floor((info.lastModified || Date.now()) / 1000) };
  }

  // blob URL 集中缓存（key=token|path）：缩略图与放大共用，dispose 统一 revoke。
  const urlCache = new Map();
  const urlKey = (item) => `${item.token}|${item.path}`;
  async function srcFor(item) {
    const key = urlKey(item);
    if (urlCache.has(key)) return urlCache.get(key);
    try {
      const file = await FS().readBlob(item.token, item.path);
      const url = URL.createObjectURL(file);
      urlCache.set(key, url);
      return url;
    } catch (_) {
      return null;
    }
  }

  function dropUrl(item) {
    const key = urlKey(item);
    const url = urlCache.get(key);
    if (url) URL.revokeObjectURL(url);
    urlCache.delete(key);
  }

  // 删除＝先进项目根 .trash/（保相对路径 + 时间戳前缀防重名），再删原件；可手动找回。
  // 大视频复制耗时——调用方负责进度与确认。
  async function trashMove(item) {
    const fs = FS();
    const file = await fs.readBlob(item.token, item.path);
    const name = item.path.split("/").pop();
    const dest = `.trash/${item.path.replace(/[^/]+$/, `${Math.floor((file.lastModified || Date.now()) / 1000)}-${name}`)}`;
    await fs.writeBinary(item.token, dest, file, file.type);
    await fs.removeFile(item.token, item.path);
    dropUrl(item);
    return dest;
  }

  function dispose() {
    urlCache.forEach((u) => URL.revokeObjectURL(u));
    urlCache.clear();
  }

  window.__MS_MEDIA_FSA__ = {
    scanStory, scanMotion, scanWorkshop, scanVoices, srcFor, dropUrl, dispose, trashMove, kindOf,
    listAuthedProjects, uploadToProject, uploadToRoot, rootReady, requestRoot, UPLOAD_DIR,
  };
})();
