(() => {
  "use strict";

  // ComfyUI 多后端任务池：配置解析（唯一实现）+ 自动选机。无 DOM、无定时器常驻，
  // 形态对齐 comfy-workflow.js：window.__MS_COMFY_POOL__ + module.exports（Node 冒烟）。
  //
  // 为什么需要它：单台 ComfyUI 自身就是一条串行队列，喂再多任务也是一个一个跑；
  // 要真并行只能多台机器。原先「本地/云端两卡、同时只启用一个」把所有提交打到同一台，
  // 多台机器形同虚设。现在 profiles 可多张、勾选进池（poolIds），提交时挑最闲的一台。
  //
  // 收敛点：此前 manshiguang:canvas-comfyui 有四份平行解析
  // （comfy-patch / comfy-node-patch / story-img / story-video），且兜底口径还不一致
  // （story-video 用 `activeId || "local"`，其余用 `profiles[0]`）。一律改走本文件。

  const COMFY_KEY = "manshiguang:canvas-comfyui";
  const PROXY_PREFIX = "/__comfy/";
  const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

  // 超时口径统一（原先画布 30min、story-img 10min，各写各的）：进池排队会推高墙钟时间，
  // 上限放宽；但「超时」不等于失败——单机串行时任务可能仍在排队，文案要这么说。
  const TIMEOUTS = {
    canvasWaitMs: 45 * 60 * 1000, // 画布节点单任务等待上限
    storyWaitMs: 20 * 60 * 1000,  // 剧情出图/出片单任务等待上限
    pollMs: 1500,
    probeMs: 4000,                // GET /queue 探测超时（远短于代理 60s，不能拖住提交）
    probeTtlMs: 2000,             // 探测结果缓存：批量并发同时选机只发一轮
    coolingMs: 30000,             // 连接失败后跳过该机的时长
  };

  const BUILTIN = [
    { id: "local", name: "本地 ComfyUI", kind: "local" },
    { id: "cloud", name: "云端 ComfyUI", kind: "cloud" },
  ];

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }
  function readStored() {
    try {
      const raw = window.localStorage.getItem(COMFY_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }

  function normalizeComfyUrl(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    const withScheme = /^https?:\/\//i.test(text) ? text : `http://${text}`;
    try {
      const url = new URL(withScheme);
      return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
    } catch (_) { return withScheme.replace(/\/+$/, ""); }
  }

  function comfyUrlError(raw) {
    const text = String(raw || "").trim();
    if (!text) return "请先填写 ComfyUI 服务地址。";
    let url;
    try { url = new URL(normalizeComfyUrl(text)); } catch (_) { return "地址格式无法识别，请填写完整 URL。"; }
    if (url.protocol === "https:") return "";
    if (url.protocol !== "http:") return "只支持 http 或 https 地址。";
    if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return "本机 http 地址只允许 127.0.0.1 / localhost；远程服务请使用 https。";
    return "";
  }

  function hostOf(base) {
    try { return new URL(base).host; } catch (_) { return base; }
  }

  // 旧单选字段兼容 + 条目规范化（勾选挂在单张卡上，不按条目 baseUrl 过滤——
  // 改地址（补斜杠/127↔localhost/重填）会让历史条目全部失配＝「我勾的变成没勾了」且不可逆）
  function normalizeSelectedWorkflow(value) {
    if (!value || typeof value !== "object" || typeof value.path !== "string" || !value.path) return null;
    const parts = value.path.split("/").filter(Boolean);
    return {
      path: value.path,
      name: typeof value.name === "string" && value.name.trim() ? value.name.trim() : (parts[parts.length - 1] || value.path),
      size: Number.isFinite(value.size) ? value.size : 0,
      modified: Number.isFinite(value.modified) ? value.modified : 0,
      nodeCount: Number.isFinite(value.nodeCount) ? value.nodeCount : 0,
      fetchedAt: Number.isFinite(value.fetchedAt) ? value.fetchedAt : 0,
      baseUrl: typeof value.baseUrl === "string" ? value.baseUrl : "",
      // 勾选条目上的「禁用」旁路（缺省＝启用）。禁用＝保留记录（免重新校验），
      // 但不进画布节点/数字人/工坊/模板的下拉，也不参与逐个读取。
      enabled: value.enabled !== false,
    };
  }

  // 勾选清单原样（含「已禁用」条目）：仅存储重建（migrate）用它——禁用只藏可见性、不删记录，
  // 否则下次 readComfyState 就把旁路抹了，用户想再启用还得重新勾选+校验。
  function checkedEntriesOf(profile) {
    const list = Array.isArray(profile?.selectedWorkflows) ? profile.selectedWorkflows : [];
    const out = list.map(normalizeSelectedWorkflow).filter(Boolean);
    if (!out.length) {
      const legacy = normalizeSelectedWorkflow(profile?.selectedWorkflow);
      if (legacy) out.push(legacy);
    }
    return out;
  }

  // 勾选且启用的条目＝一切消费方的唯一入口（画布节点下拉、story 出图/出片、__MS_COMFY__ 广播）。
  function selectedWorkflowsOf(profile) {
    return checkedEntriesOf(profile).filter((item) => item.enabled);
  }

  function checkedPathsOf(profile) {
    return new Set(selectedWorkflowsOf(profile).map(item => item.path));
  }

  function headersOf(profile) {
    const headers = {};
    const key = String(profile?.apiKey || "").trim();
    if (key) headers["X-MS-Comfy-Key"] = key;
    return headers;
  }

  function makeCloudId() {
    let rand = "";
    try { rand = String(crypto.randomUUID()).replace(/-/g, "").slice(0, 8); } catch (_) { rand = ""; }
    if (!rand) rand = (Date.now().toString(36) + Math.random().toString(36).slice(2, 8)).slice(0, 8);
    return `cloud-${rand}`;
  }

  // v2（两张固定卡 + activeId 唯一后端）→ v3（多卡 + poolIds 进池）。
  // 关键取舍：迁移后池 = 原「启用那台」，行为与升级前逐字节一致；
  // 要并行须用户显式把别的卡拉进池——不做「全部自动进池」，免得把任务静默派到
  // 某台其实缺节点/缺模型的机器（同镜像是假设，不是事实）。
  function migrate(raw) {
    const stored = raw && typeof raw === "object" ? raw : null;
    const rawProfiles = Array.isArray(stored?.profiles) ? stored.profiles : [];
    const byId = new Map();
    for (const item of rawProfiles) {
      if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id) continue;
      if (byId.has(item.id)) continue;
      const builtin = BUILTIN.find(b => b.id === item.id);
      byId.set(item.id, {
        id: item.id,
        kind: typeof item.kind === "string" ? item.kind : (builtin ? builtin.kind : "cloud"),
        name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : (builtin ? builtin.name : item.id),
        baseUrl: typeof item.baseUrl === "string" ? item.baseUrl : (item.id === "local" ? "http://127.0.0.1:8188" : ""),
        apiKey: typeof item.apiKey === "string" ? item.apiKey : "",
        selectedWorkflows: checkedEntriesOf(item), // 含禁用条目：migrate 若走 selectedWorkflowsOf，禁用记录会在下次读取时被静默丢弃
      });
    }
    // 内置两卡恒在（local 首位）：旧 comfyBackendId 钉定与旧置顶键都靠 id 稳定才不失效
    for (const b of BUILTIN) {
      if (!byId.has(b.id)) {
        byId.set(b.id, { id: b.id, kind: b.kind, name: b.name, baseUrl: b.id === "local" ? "http://127.0.0.1:8188" : "", apiKey: "", selectedWorkflows: [] });
      }
    }
    const ordered = [];
    for (const b of BUILTIN) ordered.push(byId.get(b.id));
    for (const [id, p] of byId) if (id !== "local" && id !== "cloud") ordered.push(p);

    const ids = new Set(ordered.map(p => p.id));
    const activeId = ids.has(stored?.activeId) ? stored.activeId : "local";
    let poolIds = Array.isArray(stored?.poolIds) ? stored.poolIds.filter((id, index, arr) => ids.has(id) && arr.indexOf(id) === index) : null;
    if (!poolIds) poolIds = ids.has(activeId) ? [activeId] : ["local"];
    return { version: 3, activeId, poolIds, profiles: ordered };
  }

  function readComfyState() { return migrate(readStored()); }

  function profileById(state, id) {
    return (state?.profiles || []).find(p => p && p.id === id) || null;
  }

  // 唯一兜底口径：找不到 active 就用 local（不是 profiles[0]——多卡后顺序会变）
  function activeProfile(state) {
    return profileById(state, state?.activeId) || profileById(state, "local") || (state?.profiles || [])[0] || null;
  }

  // 进池且地址有效的成员；local 优先（同镜像同盘时本机零网络往返，平分秋色该它赢）
  function poolMembers(state) {
    const ids = new Set(state?.poolIds || []);
    return (state?.profiles || [])
      .filter(p => p && ids.has(p.id))
      .map(toMember)
      .filter(m => m.base && !comfyUrlError(m.baseUrl))
      .sort((a, b) => (a.kind === "local" ? 0 : 1) - (b.kind === "local" ? 0 : 1));
  }

  // member 同时保持 profile 的字段形状（baseUrl 原样/apiKey/selectedWorkflows），
  // 让 comfyHeaders(profile)/normalizeComfyUrl(profile.baseUrl) 这些老调用点直接吃 member，
  // 不用把每个下游函数都改成认新结构。
  function toMember(profile) {
    const base = normalizeComfyUrl(profile?.baseUrl);
    return {
      id: profile.id,
      name: profile.name || profile.id,
      kind: profile.kind || "cloud",
      baseUrl: profile?.baseUrl || "",
      apiKey: profile?.apiKey || "",
      base,
      headers: headersOf(profile),
      selectedWorkflows: profile?.selectedWorkflows || [],
    };
  }

  function poolSize(state) { return poolMembers(state || readComfyState()).length; }

  // ================= 调度状态（页面内；跨 iframe 各自独立，见文件尾边界说明） =================
  const inflight = new Map();      // profileId -> 本页已派未结束的任务数
  const cooling = new Map();       // profileId -> 冷却到期时间戳
  const probes = new Map();        // base -> { load, at, pending }（同 base 单飞去重）

  function acquire(id) { inflight.set(id, (inflight.get(id) || 0) + 1); }
  function release(id) {
    const next = (inflight.get(id) || 0) - 1;
    if (next > 0) inflight.set(id, next); else inflight.delete(id);
  }
  function markCooling(id, ms = TIMEOUTS.coolingMs) { cooling.set(id, Date.now() + ms); }
  function isCooling(id) {
    const until = cooling.get(id);
    if (!until) return false;
    if (Date.now() >= until) { cooling.delete(id); return false; }
    return true;
  }

  // ComfyUI GET /queue → running+pending。返回 null＝探不到（不当失败剔除，只降权）。
  async function probeQueue(member) {
    const hit = probes.get(member.base);
    if (hit && Date.now() - hit.at < TIMEOUTS.probeTtlMs) return hit.load;
    if (hit && hit.pending) return hit.pending;
    const pending = (async () => {
      let load = null;
      try {
        const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUTS.probeMs) : null;
        const resp = await fetch(`${PROXY_PREFIX}queue?base=${encodeURIComponent(member.base)}`, {
          method: "GET", cache: "no-store", headers: member.headers, signal: ctrl?.signal,
        });
        if (timer) clearTimeout(timer);
        if (resp.ok) {
          const payload = JSON.parse(await resp.text());
          const running = Array.isArray(payload?.queue_running) ? payload.queue_running.length : 0;
          const pendingList = Array.isArray(payload?.queue_pending) ? payload.queue_pending.length : 0;
          load = running + pendingList;
        }
      } catch (_) { load = null; }
      probes.set(member.base, { load, at: Date.now(), pending: null });
      return load;
    })();
    // 占位缓存 in-flight Promise，同 base 的并发调用共享这一次探测（await 前的同步段）
    probes.set(member.base, { load: hit?.load ?? null, at: hit?.at ?? 0, pending });
    return await pending;
  }

  // 「连不上」判定（换机重试 / 冷却都用它）：工作流自身报错绝不换机——同镜像同盘，
  // 换一台必同错，白烧一次排队。**超时也不换**：任务可能仍在该机排队，重试等于重复出图。
  // 代理把上游不可达转成中文「ComfyUI 不可达：…」，浏览器侧是 TypeError: Failed to fetch，
  // 故按报文匹配（宁可漏判不冷却，也别误判换机）。
  function looksUnreachable(error) {
    const text = String((error && error.message) || error || "");
    return /不可达|无法连接|Failed to fetch|NetworkError|net::|ECONN|ETIMEDOUT|ENOTFOUND|ConnectionRefused/i.test(text);
  }

  // 「工作流文件不在被派那台」判定：勾选清单挂在**当前配置**卡上，自动分配却按池挑机，
  // 两者可以不是同一台——文件只存在云端时派到本机必 404（用户口径 20261223）。
  // 读盘处统一打 `workflowMissing` 标；报文兜底留给没打标的老调用点。
  // 与 looksUnreachable 互斥：404 是「机器活着但没这个文件」，冷却会误伤该机其它任务。
  // 换机不需要额外原语——pickTarget 的 excludeIds 排空池后自带「回落当前配置」那台。
  function looksMissingWorkflow(error) {
    if (error && error.workflowMissing) return true;
    return /HTTP 404|没有该工作流文件|不存在该工作流/i.test(String((error && error.message) || error || ""));
  }

  function isConnectStatus(status) { return status === 502 || status === 503 || status === 504; }

  // 决策段（排序→acquire）串成一条链，护住「同页两个 pickTarget 都派到同一台」：
  // 探测跑在锁**外**（并发、有缓存），锁内只有同步段，持有时间微秒级——
  // 不能把探测放锁内，那会让一次提交卡在某台死机的 4s 超时后面。
  let pickTail = Promise.resolve();
  function lockDecision(fn) {
    const run = pickTail.then(fn);
    pickTail = run.then(() => {}, () => {});
    return run;
  }

  /**
   * 挑一台机器。**成功返回即已 acquire，调用方必须 finally release(id)。**
   * @param overrideId 钉定的 profileId（""＝自动）。钉定忠实：不可达也不换机。
   * @param excludeIds 自动分配时排除（连接级失败换机重试用）
   * @param onNotice(text) 中文提示回调（钉定失效降级为自动 / 全冷却仍尝试）
   */
  async function pickTarget({ overrideId = "", excludeIds = [], onNotice = () => {} } = {}) {
    const state = readComfyState();
    const all = (state.profiles || []).map(toMember);

    if (overrideId) {
      const pinned = all.find(m => m.id === overrideId);
      // 钉定允许池外卡：池开关只约束「自动」
      if (pinned && pinned.base && !comfyUrlError(pinned.baseUrl)) {
        acquire(pinned.id);
        return pinned;
      }
      onNotice(pinned ? `钉定的「${pinned.name}」没有有效服务地址，本次改用自动分配。` : "钉定的后端已从设置里删除，本次改用自动分配。");
    }

    let members = poolMembers(state).filter(m => !excludeIds.includes(m.id));
    if (!members.length) {
      const active = activeProfile(state);
      const fallback = active ? toMember(active) : null;
      members = fallback && fallback.base && !excludeIds.includes(fallback.id) ? [fallback] : [];
    }
    if (!members.length) {
      throw new Error(excludeIds.length
        ? `任务池里的机器都试过一轮仍不可达（${excludeIds.join("、")}）。请检查云端 ComfyUI 是否在运行。`
        : "没有可用的 ComfyUI：到「设置 · ComfyUI 设置」填好服务地址，并把机器勾选进任务池。");
    }

    let alive = members.filter(m => !isCooling(m.id));
    const allCooling = !alive.length;
    if (allCooling) alive = members;

    const loads = await Promise.all(alive.map(m => probeQueue(m)));
    // 探测在锁外并发跑，**排序+acquire 必须在锁内**：探测那 0~4 秒里另一个 pickTarget
    // 可能已经派了最闲的那台，锁内重读 inflight 才会看到并让开（否则同刻两派撞同一台）。
    return lockDecision(() => {
      const scored = alive.map((m, i) => ({
        m,
        load: loads[i],                 // null＝探测失败，只降权不剔除
        local: inflight.get(m.id) || 0,
        builtin: m.kind === "local" ? 0 : 1,
      }));
      scored.sort((a, b) => {
        const an = a.load === null ? Infinity : a.load + a.local;
        const bn = b.load === null ? Infinity : b.load + b.local;
        if (an !== bn) return an - bn;
        if (a.local !== b.local) return a.local - b.local;
        return a.builtin - b.builtin;   // 平分秋色本机优先（确定性：避免每次刷新换机器）
      });
      if (allCooling) onNotice("任务池里的机器近 30 秒都连不上，仍按最闲的一台尝试。");
      const best = scored[0].m;
      acquire(best.id);
      return best;
    });
  }

  function publish() {
    const state = readComfyState();
    const active = activeProfile(state);
    const baseUrl = active ? normalizeComfyUrl(active.baseUrl) : "";
    const selectedWorkflows = active ? selectedWorkflowsOf(active).map(item => ({ ...item })) : [];
    window.__MS_COMFY__ = {
      activeId: active?.id || "",
      baseUrl,
      apiKey: active?.apiKey || "",
      selectedWorkflows,
      selectedWorkflow: selectedWorkflows[0] || null, // 兼容旧消费者
      pool: poolMembers(state).map(m => ({ id: m.id, name: m.name, base: m.base, kind: m.kind })),
      poolIds: (state.poolIds || []).slice(),
      profiles: state.profiles.map(p => ({ id: p.id, name: p.name, kind: p.kind, baseUrl: p.baseUrl })),
      updatedAt: Date.now(),
    };
    window.dispatchEvent(new CustomEvent("manshiguang:comfy-changed", { detail: window.__MS_COMFY__ }));
    return state;
  }

  function writeComfyState(state) {
    try { window.localStorage.setItem(COMFY_KEY, JSON.stringify(state)); } catch (_) {}
    publish();
  }

  const api = {
    COMFY_KEY, PROXY_PREFIX, TIMEOUTS, BUILTIN,
    escapeHtml, normalizeComfyUrl, comfyUrlError, hostOf,
    readComfyState, writeComfyState, publish,
    selectedWorkflowsOf, checkedEntriesOf, checkedPathsOf, headersOf, makeCloudId,
    profileById, activeProfile, poolMembers, poolSize, toMember,
    inflight, acquire, release, markCooling, isCooling, probeQueue,
    pickTarget, looksUnreachable, looksMissingWorkflow, isConnectStatus,
  };
  if (typeof window !== "undefined") window.__MS_COMFY_POOL__ = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;

  // 已知边界（不做静默承诺，docs 同步）：
  // 1) inflight 只在**本页 realm** 内生效。画布 iframe / 设置页 iframe / 剧情页各自独立，
  //    同刻提交理论上可能挑到同一台——后果只是少一路并行（单机自身仍串行），正确性不破。
  // 2) /queue 探测每次提交多一次往返；TTL 2s + 同 base 单飞，批量并发摊薄。宁短勿长，
  //    设太长久把 pending 数看旧、双派热机。
})();
