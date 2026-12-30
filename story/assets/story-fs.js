(() => {
  "use strict";

  // 剧情导演台文件层：直接读写与画布桥接层同库同 store 的授权目录 handle。
  // 复用 game.js 的做法（非画布页也能拿 handle），不加载 web-bridge.js，
  // 避免把画布的 fetch/图片 src 补丁副作用带进这一页。
  // 约定：一个授权目录 = 一个项目（方案①），不改动 剧集/<EP>/ 文件约定。
  // 所有拒绝路径 throw new Error(中文)，绝不静默成功。

  const DB_NAME = "manshiguang-canvas-bridge";
  const DB_VERSION = 1;
  const STORE = "directoryHandles";
  const REGISTRY_KEY = "story:projects";
  // 一级根目录：画布另有 bridge:default；导演台/数字人/图片工坊/音色库各一条独立记录、互不影响。
  // token 域前缀：story→"root:"、motion→"mroot:"、workshop→"wroot:"、voices→"vroot:"；
  // 后接根内相对路径，句柄从对应根记录逐级下钻。
  const ROOT_KEYS = { story: "bridge:root", motion: "bridge:motion", workshop: "bridge:workshop", voices: "bridge:voices" };
  const ROOT_PREFIXES = { story: "root:", motion: "mroot:", workshop: "wroot:", voices: "vroot:" };
  const rootKeyOf = (domain) => ROOT_KEYS[domain] || ROOT_KEYS.story;
  const prefixOf = (domain) => ROOT_PREFIXES[domain] || ROOT_PREFIXES.story;
  const STORY_SUBDIR = "导演台"; // 导演台根内项目区（对账候选路径）
  const MOTION_SUBDIR = "数字人"; // 数字人根内作品区（motion-data 扫这层）
  // 各域根内的层名（授权目录名==层名时塌陷为容器）；新域仅设置页授权，暂无页面按层建项目。
  const SUBDIR_LAYERS = { story: STORY_SUBDIR, motion: MOTION_SUBDIR, workshop: "图片工坊", voices: "音色库" };
  const DOMAIN_LABELS = { story: "导演台", motion: "数字人", workshop: "图片工坊", voices: "音色库" };
  const layerOf = (domain) => SUBDIR_LAYERS[domain] || STORY_SUBDIR;
  // 容器即根：授权文件夹名==本域层名时不再套娃（项目/作品直接落根下），结果快照进根记录 subdir。
  // 不做实时比较——根改名或同名子文件夹会让布局在已有卡底下翻转。
  function computeSubdir(domain, name) {
    const want = layerOf(domain);
    return String(name || "").trim() === want ? "" : want;
  }
  async function effectiveSubdir(domain = "story") {
    const layer = layerOf(domain);
    const rec = await idbGet(rootKeyOf(domain));
    if (!rec?.handle) return layer;
    return typeof rec.subdir === "string" ? rec.subdir : computeSubdir(domain, rec.name);
  }
  // motion 前缀唯一分叉点：mroot: 跟快照走，旧 webdir:/root: 项目卡恒保留 数字人/（双轨历史作品）。
  async function motionPrefixFor(token) {
    return domainOfToken(token) === "motion" ? await effectiveSubdir("motion") : MOTION_SUBDIR;
  }
  function domainOfToken(token) {
    const t = String(token || "");
    for (const [dm, pfx] of Object.entries(ROOT_PREFIXES)) if (t.startsWith(pfx)) return dm;
    return null;
  }
  // 嵌入顶层工作台时目录授权必须走 shell 代理（顶层窗口）；story/motion/settings 三个 iframe 共用这套协议。
  const HOST_PARAMS = ["story", "motion", "settings"];

  let dbPromise;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error("当前浏览器不支持 IndexedDB，请使用最新版 Chrome 或 Edge"));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("无法打开授权数据库"));
    });
    return dbPromise;
  }

  function idbGet(key) {
    return openDb().then((db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error || new Error("读取授权记录失败"));
      }),
    );
  }

  function idbPut(key, value) {
    return openDb().then((db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).put(value, key);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error("写入授权记录失败"));
      }),
    );
  }

  function idbDelete(key) {
    return openDb().then((db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).delete(key);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error("删除授权记录失败"));
      }),
    );
  }

  function makeToken(handle) {
    const id = window.crypto?.randomUUID
      ? window.crypto.randomUUID()
      : Date.now() + "-" + Math.random().toString(36).slice(2, 12);
    return "webdir:" + id + ":" + encodeURIComponent(handle.name || "project");
  }

  /* ===== 项目注册表（story:projects） ===== */
  async function listProjects() {
    const record = await idbGet(REGISTRY_KEY);
    return Array.isArray(record) ? record : [];
  }

  async function saveProjects(list) {
    await idbPut(REGISTRY_KEY, Array.isArray(list) ? list : []);
  }

  async function addProject(record) {
    const list = await listProjects();
    if (list.some((item) => item.token === record.token)) {
      return record;
    }
    // 同一个物理目录重复选择会拿到新 token；用 isSameEntry 比对 handle，
    // 命中已有项目就只刷新它，不再产生第二张卡（Chromium 86+，缺则退化为按 token 判重）。
    const same = await findSameEntry(record.token, list);
    if (same) {
      await idbDelete(record.token);
      same.lastOpened = Date.now();
      await saveProjects(list);
      return same;
    }
    list.push(record);
    await saveProjects(list);
    return record;
  }

  async function findSameEntry(token, list) {
    const fresh = await idbGet(token);
    if (!fresh?.handle || typeof fresh.handle.isSameEntry !== "function") return null;
    for (const item of list) {
      if (item.token === token) continue;
      const existing = await idbGet(item.token);
      if (!existing?.handle) continue;
      try {
        if (await fresh.handle.isSameEntry(existing.handle)) return item;
      } catch (_) { /* 单个比对失败不阻断 */ }
    }
    return null;
  }

  async function removeProject(token) {
    const list = await listProjects();
    await saveProjects(list.filter((item) => item.token !== token));
    // 只删 story 自己的 token 记录；画布的 bridge:default 与各自动授权互不影响。
    await idbDelete(token);
  }

  // 注册表条目补丁（现只用于 mode）：找不到 token 抛中文，静默成功＝界面以为切了。
  async function updateProject(token, patch) {
    const list = await listProjects();
    const hit = list.find((item) => item.token === token);
    if (!hit) throw new Error("项目不在注册表，无法更新");
    Object.assign(hit, patch);
    await saveProjects(list);
    return hit;
  }

  // 重命名：注册表与 token 记录里的 name 都要改，缺一边都会下次读回旧名。
  // 根 token（root:/mroot:）没有独立记录（句柄在对应 ROOT_KEYS 记录），只改注册表。
  async function renameProject(token, name) {
    const clean = String(name || "").trim();
    if (!clean) throw new Error("项目名称不能为空");
    const isRoot = domainOfToken(token) !== null;
    const record = isRoot ? null : await idbGet(token);
    if (!isRoot && !record) throw new Error("未找到项目授权记录");
    if (record) {
      record.name = clean;
      await idbPut(token, record);
    }
    const list = await listProjects();
    const found = list.find((item) => item.token === token);
    if (!found) throw new Error("项目不在项目列表里，请刷新后重试");
    found.name = clean;
    await saveProjects(list);
    return found;
  }

  // 复制项目卡：新 token + 同一 handle 的克隆记录。
  // 两张卡指向同一目录，但 token 各自独立，删一张不影响另一张。
  // root: 卡＝根下固定文件夹，同路径本就一卡，复制无意义（阶段2 添加项目按名建/复用）。
  async function duplicateProject(token) {
    if (domainOfToken(token) !== null) {
      throw new Error("根目录项目以文件夹为准，一个文件夹一张卡，无需复制");
    }
    const record = await idbGet(token);
    if (!record?.handle) throw new Error("未找到项目目录授权，无法复制");
    const list = await listProjects();
    const src = list.find((item) => item.token === token);
    const id = window.crypto?.randomUUID
      ? window.crypto.randomUUID()
      : Date.now() + "-" + Math.random().toString(36).slice(2, 12);
    const newToken = "webdir:" + id + ":" + encodeURIComponent(record.handle.name || "project");
    const name = (src?.name || record.name || "项目") + " 副本";
    await idbPut(newToken, { token: newToken, name, handle: record.handle, createdAt: Date.now() });
    list.push({ token: newToken, name, createdAt: Date.now(), lastOpened: 0 });
    await saveProjects(list);
    return { token: newToken, name };
  }

  async function touchProject(token) {
    const list = await listProjects();
    const found = list.find((item) => item.token === token);
    if (found) {
      found.lastOpened = Date.now();
      await saveProjects(list);
    }
    return found || null;
  }

  /* ===== 目录授权：嵌入工作台时委托顶层，独立标签页时直接选 ===== */
  function isEmbedded() {
    try {
      const params = new URLSearchParams(window.location.search);
      return window.self !== window.top && HOST_PARAMS.includes(params.get("host"));
    } catch (_) {
      return false;
    }
  }

  function requestDirectoryFromShell() {
    return new Promise((resolve, reject) => {
      const requestId = "story-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
      const cleanup = () => {
        window.removeEventListener("message", onMessage);
        window.clearTimeout(timer);
      };
      const onMessage = (event) => {
        if (event.origin !== window.location.origin) return;
        const data = event.data;
        if (!data || data.source !== "manshiguang-story-host") return;
        if (data.type !== "directory-result" || data.requestId !== requestId) return;
        cleanup();
        if (data.ok) resolve({ token: data.token, name: data.name });
        else reject(new Error(data.error || "顶层窗口未完成目录授权"));
      };
      const timer = window.setTimeout(() => {
        cleanup();
        reject(new Error("等待工作台授权超时，请重试"));
      }, 120000);
      window.addEventListener("message", onMessage);
      try {
        window.parent.postMessage(
          { source: "manshiguang-story-embed", type: "request-directory", requestId },
          window.location.origin,
        );
      } catch (error) {
        cleanup();
        reject(new Error("无法请求工作台授权目录：" + (error?.message || error)));
      }
    });
  }

  async function pickDirectoryDirect() {
    if (typeof window.showDirectoryPicker !== "function") {
      throw new Error("当前浏览器不支持选择本地目录，请使用最新版 Chrome 或 Edge");
    }
    const handle = await window.showDirectoryPicker({ mode: "readwrite" });
    const token = makeToken(handle);
    const record = { token, name: handle.name || "项目目录", handle, createdAt: Date.now() };
    await idbPut(token, record);
    return { token, name: record.name };
  }

  async function pickProjectDirectory() {
    if (isEmbedded()) return requestDirectoryFromShell();
    return pickDirectoryDirect();
  }

  /* ===== 一级根目录（story:/motion: 两条独立记录，token 域前缀区分） ===== */
  // 解析 token → {domain, rel}；非根 token 返回 null。
  function parseRootToken(token) {
    const domain = domainOfToken(token);
    if (!domain) return null;
    return { domain, rel: String(token).slice(prefixOf(domain).length) };
  }

  // 授权某域一级根：句柄写进对应 ROOT_KEYS[domain]（同 store），不落 per-project token。
  // ⚠ 必须「当前 frame 手势链内」直调 showDirectoryPicker（它是本函数首个 await，前置 idb 读取会耗尽激活）。
  // 同源 iframe（story/motion/settings）直接弹即可——画布资产卡 web-bridge.pickApiConfigDirectory 实证；
  // 委托顶层窗口在 postMessage 回调里弹**必被拒**（回调无用户激活，实测 NotAllowedError），旧 request-root-directory 代理链已删。
  // 各域弹框记住自己上次授权句柄：Chrome 不传 startIn 时所有 picker 共享全局「上次位置」，
  // 四张存储卡会互相串门（导演台弹框开出画布上次选的目录）。非手势链预热，pick 后更新。
  const rootStartHandles = {};
  (async () => {
    for (const dm of Object.keys(ROOT_KEYS)) {
      try {
        const r = await idbGet(rootKeyOf(dm));
        if (r?.handle?.getDirectoryHandle) rootStartHandles[dm] = r.handle;
      } catch (_) { /* 预热失败不影响授权 */ }
    }
  })();

  // 拆两步：pickRootHandle 只弹框不写库，saveRootHandle 落库+通知顶层 chip。
  // 设置页换根要先 isSameEntry 确认再落库（取消＝旧记录原样保留），故不能合成一步。
  // ⚠ 弹框必须「当前 frame 手势链内」直调且是本函数首个 await（前置 idb 读取会耗尽激活）；
  // 委托顶层窗口在 postMessage 回调里弹必被拒（实测 NotAllowedError），旧 request-root-directory 代理链已删。
  async function pickRootHandle(domain = "story", opts = {}) {
    if (typeof window.showDirectoryPicker !== "function") {
      throw new Error("当前浏览器不支持选择本地目录，请使用最新版 Chrome 或 Edge");
    }
    // startIn＝调用方同步传入或本域缓存的当前根句柄（假句柄跳过）：弹框开在自己上次的位置。
    const start = opts.startIn?.getDirectoryHandle ? opts.startIn : rootStartHandles[domain];
    const pickerOpts = { mode: "readwrite" };
    if (start) pickerOpts.startIn = start;
    return window.showDirectoryPicker(pickerOpts);
  }

  async function saveRootHandle(domain = "story", handle) {
    const key = rootKeyOf(domain);
    const name = handle?.name || "根目录";
    const record = { token: key, name, handle, subdir: computeSubdir(domain, name), createdAt: Date.now() };
    await idbPut(key, record);
    rootStartHandles[domain] = handle;
    // 根变了通知工作台顶层刷新左下 chip（story 域）；frame 间靠 directory-changed 既有协议。
    try {
      if (domain === "story" && window.self !== window.top) {
        window.parent.postMessage({ source: "manshiguang-asset-embed", type: "directory-changed" }, window.location.origin);
      }
    } catch (_) { /* 顶层已卸载 */ }
    return { token: key, name: record.name };
  }

  async function pickRootDirectory(domain = "story", opts = {}) {
    const handle = await pickRootHandle(domain, opts);
    return saveRootHandle(domain, handle);
  }

  async function getRootRecord(domain = "story") {
    return idbGet(rootKeyOf(domain));
  }

  // 只查不弹（同 hasPermission 语义）：某域根 token 的可用性判据＝根句柄存在且 read 已授。
  // 重启后 queryPermission 变 prompt：在用户手势链里调本函数补授权（只弹浏览器内确认条，
  // 不是系统选目录框）。非手势链调用会静默 denied，调用方保证点击上下文。
  async function requestRootPermission(domain = "story") {
    const rec = await idbGet(rootKeyOf(domain));
    const handle = rec?.handle;
    if (!handle) return false;
    if (typeof handle.queryPermission !== "function") return true;
    try {
      if ((await handle.queryPermission({ mode: "readwrite" })) === "granted") return true;
      if (typeof handle.requestPermission !== "function") return false;
      return (await handle.requestPermission({ mode: "readwrite" })) === "granted";
    } catch (_) { return false; }
  }

  async function hasRoot(domain = "story") {
    const record = await idbGet(rootKeyOf(domain));
    const handle = record?.handle;
    if (!handle) return false;
    if (typeof handle.queryPermission !== "function") return true;
    try {
      return (await handle.queryPermission({ mode: "read" })) === "granted";
    } catch (_) {
      return false;
    }
  }

  const rootRelToken = (rel, domain = "story") =>
    prefixOf(domain) + String(rel || "").replace(/^\/+/, "");

  // 在根下建（或复用）一个相对路径文件夹，返回其根 token——添加项目/新建作品免系统弹框的关键：
  // 根句柄已授权，建目录走 ensureSubdirs（getDirectoryHandle create:true），不再弹 showDirectoryPicker。
  async function ensureRootSubdir(rel, domain = "story") {
    const record = await idbGet(rootKeyOf(domain));
    if (!record?.handle) throw new Error("尚未授权根目录，请先完成一次根目录授权");
    const root = record.handle;
    if (typeof root.queryPermission === "function") {
      let state = await root.queryPermission({ mode: "readwrite" });
      if (state !== "granted" && typeof root.requestPermission === "function") {
        state = await root.requestPermission({ mode: "readwrite" });
      }
      if (state !== "granted") throw new Error("根目录授权已失效，请重新选择根目录");
    }
    const segments = splitRel(rel);
    if (!segments.length) throw new Error("子目录路径为空");
    await ensureSubdirs(root, segments);
    return rootRelToken(rel, domain);
  }

  // 根 token 解析：按域取根句柄（readwrite，缺则弹权限——调用点都在用户手势链里）再下钻相对路径。
  async function resolveRootTokenHandle(token, mode) {
    const parsed = parseRootToken(token);
    if (!parsed) throw new Error("非法的根目录 token");
    const record = await idbGet(rootKeyOf(parsed.domain));
    if (!record?.handle) {
      throw new Error(`尚未授权${DOMAIN_LABELS[parsed.domain] || "对应域"}根目录，请先在设置或对应页完成一次根目录授权`);
    }
    const root = record.handle;
    if (typeof root.queryPermission === "function") {
      let state = await root.queryPermission({ mode });
      if (state !== "granted" && typeof root.requestPermission === "function") {
        state = await root.requestPermission({ mode });
      }
      if (state !== "granted") throw new Error("根目录授权已失效，请重新选择根目录");
    }
    const segments = splitRel(parsed.rel);
    return segments.length ? await dirHandle(root, segments) : root;
  }

  // 旧项目卡对账（只并轨导演台）：webdir 句柄与 导演台根\<卡名> isSameEntry 命中，
  // 且该文件夹确实含 剧集/（证明是真项目位置）→ token 换成 root:<名>（不搬文件、不弹框），
  // 删旧 token 记录；对不上/缺 剧集/ 一律原样保留（双轨，绝不误挂）。
  // 已授根＝目录即项目：扫 根\导演台\ 下文件夹，未注册的自动补 root: 卡（磁盘零改动，
  // 只写注册表；隐藏目录跳过）。motion 不需要（作品列表本就扫根）。
  // 返回 {added, reason}：失败不再静默——reason 供调用方 toast 说人话。
  async function syncRootProjects(domain = "story") {
    const rec = await idbGet(rootKeyOf(domain));
    const root = rec?.handle;
    if (!root) return { added: [], reason: "no-record" };
    if (typeof root.getDirectoryHandle !== "function") return { added: [], reason: "bad-handle" };
    if (typeof root.queryPermission === "function") {
      let st = "granted";
      try { st = await root.queryPermission({ mode: "read" }); } catch (_) { st = "denied"; }
      if (st !== "granted") return { added: [], reason: "not-granted" }; // 重启后待重新授权
    }
    const subdir = await effectiveSubdir(domain);
    let dir;
    try { dir = subdir ? await root.getDirectoryHandle(subdir) : root; }
    catch (_) { return { added: [], reason: "no-subdir" }; } // 根下没有 导演台\/数字人\ 这层
    const names = [];
    try {
      for await (const [name, h] of dir.entries()) {
        if (h.kind !== "directory" || name.startsWith(".")) continue;
        if (!subdir && name === layerOf(domain)) continue; // 塌陷态扫根：同名层文件夹＝旧套娃残留，不当项目
        names.push(name);
      }
    } catch (e) { return { added: [], reason: "scan-fail: " + (e?.message || e) }; }
    const list = await listProjects();
    const known = new Set(list.map((p) => p.token));
    const added = [];
    for (const name of names) {
      const token = rootRelToken(subdir ? `${subdir}/${name}` : name, domain);
      if (!known.has(token)) { list.push({ token, name, createdAt: Date.now() }); known.add(token); added.push(name); }
    }
    // 卡迁移（幂等）：塌陷/复原后把旧形态 root 卡归位。物理不搬——两种 token 指向同一文件夹。
    const L = layerOf(domain);
    const prefix = L + "/";
    let pruned = 0;
    const drop = (p) => { list.splice(list.indexOf(p), 1); pruned++; };
    for (const p of list.slice()) {
      if (domainOfToken(p.token) !== domain) continue;
      const rel = parseRootToken(p.token).rel;
      if (!rel) continue;
      const segs = rel.split("/");
      if (segs.length > 2) continue; // 更深路径不动
      if (!subdir) {
        // 塌陷态：层名裸卡（root:导演台＝套娃残留）废；`导演台/<名>` 剥层——
        // 文件夹还在则孪生 root:<名> 已由重扫补入，不在则本就是死卡。
        if (segs[0] === L) drop(p);
      } else if (segs.length === 1 && known.has(rootRelToken(prefix + rel, domain))) {
        drop(p); // 复原带层：裸卡有层内孪生才废；无孪生不动（绝不误挂根外散落夹）
      }
    }
    if (added.length || pruned) await saveProjects(list);
    return { added, pruned, reason: "ok", scanned: names.length };
  }

  async function reconcileProjects() {
    const rootRecord = await idbGet(ROOT_KEYS.story);
    if (!rootRecord?.handle) return { merged: [], kept: [] };
    const root = rootRecord.handle;
    const subdir = await effectiveSubdir("story"); // 塌陷态直接比对 根\<名>
    const list = await listProjects();
    const merged = [];
    const kept = [];
    let changed = false;
    for (const item of list) {
      if (!String(item.token || "").startsWith("webdir:")) continue;
      const old = await idbGet(item.token);
      if (!old?.handle || typeof old.handle.isSameEntry !== "function") { kept.push(item.name); continue; }
      let hit = false;
      try {
        // getDirectoryHandle 只收单段名，逐级下钻
        const base = subdir ? await root.getDirectoryHandle(subdir) : root;
        const target = await base.getDirectoryHandle(item.name);
        try {
          await target.getDirectoryHandle("剧集"); // 非真项目位置不并轨
          if (await old.handle.isSameEntry(target)) hit = true;
        } catch (_) { /* 无 剧集/ ＝不是导演台项目目录 */ }
      } catch (_) { /* 根下无同名文件夹＝挂不上 */ }
      if (!hit) { kept.push(item.name); continue; }
      item.token = rootRelToken(subdir ? `${subdir}/${item.name}` : item.name, "story");
      changed = true;
      merged.push(item.name);
      await idbDelete(old.token);
    }
    if (changed) await saveProjects(list);
    return { merged, kept };
  }

  /* ===== 相对路径解析与遍历 ===== */
  // File System Access 的原生错误是英文 NotFoundError 之类，直接漏进界面没法看。
  // 统一翻成中文再往外抛（story 侧「不静默成功」，但必须是用户读得懂的失败）。
  function friendlyError(error, relPath) {
    // 翻成中文的同时保留原生 name，调用层才能区分「不存在」与真错误。
    if (error?.name === "NotFoundError") {
      return withName(new Error(`目录或文件不存在：${relPath}（确认路径拼写后点刷新）`), "NotFoundError");
    }
    if (error?.name === "NotAllowedError") {
      return withName(new Error("目录授权被拒绝或已失效，请重新添加项目"), "NotAllowedError");
    }
    if (error?.name === "SecurityError") {
      return withName(new Error("浏览器安全策略拒绝了这次目录访问，请通过本地服务器（start.bat）打开本页"), "SecurityError");
    }
    return error instanceof Error ? error : new Error(String(error));
  }

  function withName(err, name) {
    err.name = name;
    return err;
  }

  function splitRel(relPath) {
    const raw = String(relPath || "").replace(/\\/g, "/");
    const segments = raw.split("/").filter((part) => part && part !== ".");
    if (raw.startsWith("/") || segments.some((part) => part === "..")) {
      throw new Error("非法路径：" + relPath);
    }
    return segments;
  }

  async function rootHandle(token, mode = "read") {
    if (domainOfToken(token)) {
      return resolveRootTokenHandle(token, mode);
    }
    const record = await idbGet(token);
    if (!record?.handle) {
      throw new Error("未找到项目目录授权，请重新添加项目");
    }
    const handle = record.handle;
    if (typeof handle.queryPermission === "function") {
      let state = await handle.queryPermission({ mode });
      if (state !== "granted" && typeof handle.requestPermission === "function") {
        state = await handle.requestPermission({ mode });
      }
      if (state !== "granted") {
        throw new Error("项目目录授权已失效，请重新添加项目");
      }
    }
    return handle;
  }

  // 逐级创建子目录（写文件用）。授权是 readwrite，缺失目录才建，已存在则复用。
  async function ensureSubdirs(root, segments) {
    let dir = root;
    for (const segment of segments) {
      dir = await dir.getDirectoryHandle(segment, { create: true });
    }
    return dir;
  }

  async function dirHandle(root, segments) {
    let dir = root;
    for (const segment of segments) {
      dir = await dir.getDirectoryHandle(segment);
    }
    return dir;
  }

  // 遍历到 relPath 的父目录并返回 { parent, name }；relPath 指向文件时用。
  async function resolveFile(root, relPath) {
    const segments = splitRel(relPath);
    if (!segments.length) throw new Error("文件路径为空");
    const name = segments[segments.length - 1];
    const parents = segments.slice(0, -1);
    const parent = parents.length ? await dirHandle(root, parents) : root;
    return { parent, name };
  }

  async function readText(token, relPath) {
    try {
      const root = await rootHandle(token);
      const { parent, name } = await resolveFile(root, relPath);
      const fileHandle = await parent.getFileHandle(name);
      const file = await fileHandle.getFile();
      return { text: await file.text(), lastModified: file.lastModified, name };
    } catch (error) {
      throw friendlyError(error, relPath);
    }
  }

  // 写文本：父目录逐级创建，覆盖同名文件。失败抛中文，不静默。
  async function writeText(token, relPath, content) {
    const root = await rootHandle(token, "readwrite");
    const segments = splitRel(relPath);
    if (!segments.length) throw new Error("文件路径为空");
    const name = segments[segments.length - 1];
    const parents = segments.slice(0, -1);
    const parent = parents.length ? await ensureSubdirs(root, parents) : root;
    const fileHandle = await parent.getFileHandle(name, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(new Blob([String(content ?? "")], { type: "text/plain;charset=utf-8" }));
    await writable.close();
    return { name, lastModified: Date.now() };
  }

  // 写二进制（图片等）：与 writeText 同一套目录句柄/逐级建目录/覆盖同名逻辑，只是把
  // text Blob 换成任意 Blob。FileSystemWritableFileStream.write 本就接受 Blob/BufferSource。
  async function writeBinary(token, relPath, blob, mime) {
    const root = await rootHandle(token, "readwrite");
    const segments = splitRel(relPath);
    if (!segments.length) throw new Error("文件路径为空");
    const name = segments[segments.length - 1];
    const parents = segments.slice(0, -1);
    const parent = parents.length ? await ensureSubdirs(root, parents) : root;
    const fileHandle = await parent.getFileHandle(name, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(blob instanceof Blob ? blob : new Blob([blob], mime ? { type: mime } : undefined));
    await writable.close();
    return { name, lastModified: Date.now() };
  }

  // 读二进制（图片等）：返回 File，调用方 URL.createObjectURL 回显。项目目录不在
  // ALLOWED_FOLDERS，/ __media/ 读不到，只能走 FSA 本地读。
  async function readBlob(token, relPath) {
    try {
      const root = await rootHandle(token);
      const { parent, name } = await resolveFile(root, relPath);
      const fileHandle = await parent.getFileHandle(name);
      const file = await fileHandle.getFile();
      return file;
    } catch (error) {
      throw friendlyError(error, relPath);
    }
  }

  // 删单个文件（真删、不可恢复；确认台删资产出图用）。不存在时随 removeEntry 抛错。
  async function removeFile(token, relPath) {
    const root = await rootHandle(token, "readwrite");
    const { parent, name } = await resolveFile(root, relPath);
    await parent.removeEntry(name);
    return { name };
  }

  async function fileMeta(token, relPath) {
    const root = await rootHandle(token);
    const { parent, name } = await resolveFile(root, relPath);
    try {
      const fileHandle = await parent.getFileHandle(name);
      const file = await fileHandle.getFile();
      return { exists: true, lastModified: file.lastModified, size: file.size };
    } catch (_) {
      return { exists: false };
    }
  }

  // 只读列目录：返回 { dirs:[{name}], files:[{name,ext}] }，不递归。
  async function listDir(token, relPath) {
    const root = await rootHandle(token);
    const segments = splitRel(relPath);
    const dir = segments.length ? await dirHandle(root, segments) : root;
    const dirs = [];
    const files = [];
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === "directory") dirs.push({ name });
      else {
        const dot = name.lastIndexOf(".");
        files.push({ name, ext: dot > 0 ? name.slice(dot).toLowerCase() : "" });
      }
    }
    const sorter = (a, b) => a.name.localeCompare(b.name, "zh-CN");
    dirs.sort(sorter);
    files.sort(sorter);
    return { dirs, files };
  }

  // 列目录并带文件时间戳/大小（项目卡统计用）。传 onlyNames（数组/集合）时，
  // 只对名单内文件 getFile() 取时间戳——大目录逐文件 getFile 会明显拖慢扫描。
  async function listDirDetail(token, relPath, onlyNames) {
    const wanted = onlyNames ? new Set(onlyNames) : null;
    const root = await rootHandle(token);
    const segments = splitRel(relPath);
    const dir = segments.length ? await dirHandle(root, segments) : root;
    const dirs = [];
    const files = [];
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === "directory") {
        dirs.push({ name });
        continue;
      }
      const dot = name.lastIndexOf(".");
      const item = { name, ext: dot > 0 ? name.slice(dot).toLowerCase() : "", lastModified: 0, size: 0 };
      if (!wanted || wanted.has(name)) {
        try {
          const file = await handle.getFile();
          item.lastModified = file.lastModified || 0;
          item.size = file.size || 0;
        } catch (_) { /* 单文件读属性失败不影响其余 */ }
      }
      files.push(item);
    }
    const sorter = (a, b) => a.name.localeCompare(b.name, "zh-CN");
    dirs.sort(sorter);
    files.sort(sorter);
    return { dirs, files };
  }

  // 递归删除目录（删本集用）。优先 removeEntry(recursive)，
  // 引擎不支持时手动下钻删干净再删自身；失败抛中文，不静默。
  async function removeTree(token, relPath) {
    const root = await rootHandle(token, "readwrite");
    const segments = splitRel(relPath);
    if (!segments.length) throw new Error("路径为空，拒绝删除项目根目录");
    const name = segments[segments.length - 1];
    const parents = segments.slice(0, -1);
    const parent = parents.length ? await dirHandle(root, parents) : root;
    try {
      await parent.removeEntry(name, { recursive: true });
      return;
    } catch (error) {
      if (error?.name !== "TypeError") throw friendlyError(error, relPath);
    }
    const dir = await parent.getDirectoryHandle(name);
    async function drain(d) {
      const kids = [];
      for await (const entry of d.entries()) kids.push(entry);
      for (const [childName, handle] of kids) {
        if (handle.kind === "directory") await drain(handle);
        else await d.removeEntry(childName);
      }
    }
    await drain(dir);
    await parent.removeEntry(name);
  }

  // 真重命名磁盘条目：token＝裸根（root:/mroot:），relPath＝项目相对路径，newName＝新夹名。
  // 先探测原生 move()（草案 API，Chrome 156 本地盘实测未挂出）；缺能力回退
  // 「复制到新名→删源」：同根内句柄读写互通，大夹（成片几 GB）会慢但可用，
  // 复制失败源目录原样、可重跑。onFallback 回调供调用方先提示耗时。
  async function moveEntry(token, relPath, newName, onFallback) {
    const clean = String(newName || "").trim();
    if (!clean) throw new Error("新名称不能为空");
    if (/[\\/:*?"<>|]/.test(clean)) throw new Error("新名称含路径非法字符");
    const segments = splitRel(relPath);
    if (!segments.length) throw new Error("路径为空，拒绝重命名根目录");
    const name = segments[segments.length - 1];
    if (clean === name) return { renamed: true, native: false };
    const root = await rootHandle(token, "readwrite");
    const parent = segments.length > 1 ? await dirHandle(root, segments.slice(0, -1)) : root;
    try { await parent.getDirectoryHandle(clean); throw new Error(`已存在同名文件夹「${clean}」`); }
    catch (e) { if (String(e?.message).startsWith("已存在同名")) throw e; }
    try {
      if (typeof parent.move === "function") { await parent.move(name, clean); return { renamed: true, native: true }; }
      const child = await parent.getDirectoryHandle(name);
      if (typeof child.move === "function") { await child.move(clean); return { renamed: true, native: true }; }
    } catch (e) {
      if (String(e?.message).startsWith("已存在同名")) throw e;
      // 原生 move 存在但失败（跨卷/权限等）→ 同样落回复制轨，错误只作兜底参考。
    }
    // 回退轨：复制→删源。任何一步失败都不删源，旧目录保持完整。
    if (typeof onFallback === "function") await onFallback();
    const src = segments.join("/");
    const dst = segments.slice(0, -1).concat(clean).join("/");
    try { await copyTreeHandle(root, root, src, dst); }
    catch (e) { throw friendlyError(e, `${name} → ${clean}（复制）`); }
    await removeTree(token, src);
    return { renamed: true, native: false };
  }

  // 同一根句柄内的树复制：src 不存在则拒绝；同名文件覆盖。
  async function copyTreeHandle(root, srcDir, srcRel, dstRel) {
    const src = await dirHandle(root, splitRel(srcRel));
    const dst = await ensureSubdirs(root, splitRel(dstRel));
    async function walk(from, to) {
      for await (const entry of from.values()) {
        if (entry.kind === "directory") {
          await walk(entry, await to.getDirectoryHandle(entry.name, { create: true }));
        } else {
          const file = await entry.getFile();
          const fh = await to.getFileHandle(entry.name, { create: true });
          const w = await fh.createWritable();
          await w.write(file);
          await w.close();
        }
      }
    }
    await walk(src, dst);
  }

  // 同根内**跨目录**移动（回收站收纳/还原用）：目标父目录逐级创建，同名冲突抛中文由调用方改名。
  // 原生 move() 只能同父改名（上方 moveEntry 实证 Chrome 未挂出跨父能力），故一律「复制→删源」；
  // 任一步失败都不删源，原件保持完整可重跑。源是目录还是文件自动判别。
  async function moveTo(token, srcRel, dstRel) {
    const root = await rootHandle(token, "readwrite");
    const src = splitRel(srcRel), dst = splitRel(dstRel);
    if (!src.length || !dst.length) throw new Error("路径为空，拒绝移动");
    const srcParent = src.length > 1 ? await dirHandle(root, src.slice(0, -1)) : root;
    const srcName = src[src.length - 1];
    let isDir = true, srcHandle = null;
    try { srcHandle = await srcParent.getDirectoryHandle(srcName); }
    catch (_) { isDir = false; srcHandle = await srcParent.getFileHandle(srcName); }
    const dstParent = dst.length > 1 ? await ensureSubdirs(root, dst.slice(0, -1)) : root;
    const dstName = dst[dst.length - 1];
    const clash = isDir ? await dstParent.getDirectoryHandle(dstName).catch(() => null)
                        : await dstParent.getFileHandle(dstName).catch(() => null);
    if (clash) throw new Error(`目标已存在：${dstName}`);
    if (isDir) await copyTreeHandle(root, root, src.join("/"), dst.join("/"));
    else {
      const fh = await dstParent.getFileHandle(dstName, { create: true });
      const w = await fh.createWritable();
      await w.write(await srcHandle.getFile());
      await w.close();
    }
    if (isDir) await removeTree(token, src.join("/"));
    else await srcParent.removeEntry(srcName);
    return { moved: true, kind: isDir ? "dir" : "file" };
  }

  // root: 卡改名＝磁盘夹改名 + 注册表 token/显示名同步（旧 token 编码的是路径，必须换）。
  // webdir 卡句柄没有可寻父目录，只改显示名（调用方按域分支）。
  async function renameRootProject(oldToken, newName, onFallback) {
    const parsed = parseRootToken(oldToken);
    if (!parsed) throw new Error("仅根目录项目支持磁盘改名");
    const segments = splitRel(parsed.rel);
    if (!segments.length) throw new Error("根目录本身不是项目，拒绝改名");
    await moveEntry(prefixOf(parsed.domain), segments.join("/"), newName, onFallback);
    const newToken = rootRelToken(segments.slice(0, -1).concat(String(newName).trim()).join("/"), parsed.domain);
    const list = await listProjects();
    const found = list.find((item) => item.token === oldToken);
    if (found) { found.token = newToken; found.name = String(newName).trim(); await saveProjects(list); }
    return found || { token: newToken, name: String(newName).trim() };
  }

  // root: 卡删除＝真删磁盘文件夹（清注册表行）；webdir 卡无父句柄，走 removeProject 移卡。
  async function removeRootProject(token) {
    const parsed = parseRootToken(token);
    if (!parsed) throw new Error("仅根目录项目支持磁盘删除");
    if (!parsed.rel) throw new Error("根目录本身不是项目，拒绝删除");
    await removeTree(prefixOf(parsed.domain), parsed.rel);
    const list = await listProjects();
    await saveProjects(list.filter((item) => item.token !== token));
  }

  // 只查权限不弹窗（requestPermission 会弹系统框；选项目页自动扫描只扫已授权的）。
  async function hasPermission(token) {
    // 根 token＝对应域根句柄在且已授即算可用；相对子目录不存在不在此报错（调用方 NotFoundError 兜）。
    const domain = domainOfToken(token);
    if (domain) {
      return hasRoot(domain);
    }
    const record = await idbGet(token);
    const handle = record?.handle;
    if (!handle) return false;
    if (typeof handle.queryPermission !== "function") return true;
    try {
      return (await handle.queryPermission({ mode: "read" })) === "granted";
    } catch (_) {
      return false;
    }
  }

  window.__MS_STORY_FS__ = {
    listProjects,
    addProject,
    updateProject,
    removeProject,
    renameProject,
    duplicateProject,
    touchProject,
    pickProjectDirectory,
    pickDirectoryDirect,
    isEmbedded,
    readText,
    writeText,
    writeBinary,
    readBlob,
    removeFile,
    fileMeta,
    listDir,
    listDirDetail,
    hasPermission,
    removeTree,
    moveEntry,
    moveTo,
    renameRootProject,
    removeRootProject,
    // 一级根目录（story:→root:/motion:→mroot: 两条独立记录）
    ROOT_KEYS,
    STORY_SUBDIR,
    MOTION_SUBDIR,
    domainOfToken,
    parseRootToken,
    pickRootDirectory,
    pickRootHandle,
    saveRootHandle,
    getRootRecord,
    hasRoot,
    requestRootPermission,
    rootRelToken,
    ensureRootSubdir,
    effectiveSubdir,
    motionPrefixFor,
    reconcileProjects,
    syncRootProjects,
  };
})();
