/* stocks.js：股票分析页视图层（数据 stocks-data.js / 图表 stocks-chart.js，机制见 docs/stocks.md）。
   自选列表存 LS；行情只在页面可见时拉，不落存储。AI 解读复用 story-gen 的文本通道。 */
(() => {
  "use strict";

  const D = () => window.__MS_STOCKS__;
  const CH = () => window.__MS_STOCKS_CHART__;
  const GEN = () => window.__MS_STORY_GEN__ || null;
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const K_WATCH = "manshiguang:stocks:watch";
  const K_PERIOD = "manshiguang:stocks:period";
  const K_SUB = "manshiguang:stocks:sub";
  const K_VIEW = "manshiguang:stocks:view";
  const LIMIT = 40;
  const DEFAULTS = [
    { sym: "sh000001", name: "上证指数" },
    { sym: "sz399001", name: "深证成指" },
    { sym: "sz399006", name: "创业板指" },
    { sym: "sh000300", name: "沪深300" },
  ];
  const PERIODS = [
    { id: "minute", label: "分时" },
    { id: "day", label: "日K" },
    { id: "week", label: "周K" },
    { id: "month", label: "月K" },
    { id: "m60", label: "60分" },
    { id: "m30", label: "30分" },
    { id: "m15", label: "15分" },
    { id: "m5", label: "5分" },
  ];
  const SUBS = [
    { id: "vol", label: "VOL" },
    { id: "macd", label: "MACD" },
    { id: "rsi", label: "RSI" },
    { id: "none", label: "隐藏" },
  ];
  // 子 tab：quote＝看盘主区（左自选+图），其余为发现型榜单/快讯，点行跳回 quote
  const VIEWS = [
    { id: "quote", label: "行情分析" },
    { id: "rankIndex", label: "指数分析" },
    { id: "rankHot", label: "热门股票" },
    { id: "rankEtf", label: "热门ETF" },
    { id: "news", label: "热门信息" },
  ];
  // 固定池（代码已批量实测有效）；排序在前端做（源无 CORS 友好的全市场 ETF 榜）
  const INDEX_POOL = [
    "sh000001", "sz399001", "sz399006", "sh000300", "sh000905", "sh000852",
    "sh000688", "sh000016", "bj899050", "r_hkHSI",
  ];
  const ETF_POOL = [
    "sh510300", "sh510500", "sh512100", "sh588000", "sh510050", "sh510310", "sh512880",
    "sh512690", "sh512480", "sh512010", "sh512800", "sh515790", "sh513100", "sh513180",
    "sh518880", "sh513050", "sh510150", "sz159915", "sz159919", "sz159949", "sz159901",
    "sz159928", "sz159995", "sz159755", "sz159611", "sz159865",
  ];
  // 各榜单分区的排序页签；pool 型 key＝前端排序字段，sina 型 key＝接口 sort 参数
  const RANK_KINDS = {
    rankIndex: { src: "pool", note: "指数无换手/PE，报价口径同自选列表", sorts: [["pct", "涨跌幅"], ["turnover", "成交额"]] },
    rankEtf: { src: "pool", note: "人工整理的宽基+行业活跃 ETF 池，按当日行情排序", sorts: [["pct", "涨跌幅"], ["turnover", "成交额"], ["mcap", "规模"]] },
    rankHot: { src: "sina", note: "沪深京 A 股全市场榜（新浪），成交额＝亿 / 换手＝%", sorts: [["changepercent", "涨幅榜"], ["amount", "成交额榜"], ["turnoverratio", "换手榜"]] },
    news: { src: "news", note: "东财要闻列表，仅标题与摘要，点击开原文" },
  };

  const state = {
    watch: [],
    quotes: new Map(),
    current: null,
    period: localStorage.getItem(K_PERIOD) || "day",
    sub: localStorage.getItem(K_SUB) || "vol",
    loading: false,
    poll: 0,
    searchTimer: 0,
    kline: null,
    genBusy: false,
    view: localStorage.getItem(K_VIEW) || "quote",
    rankSort: "pct",
    rankBusy: false,
    newsPage: 1,
  };
  let chart = null;

  function toast(msg, bad) {
    const t = $("#wsToast");
    if (!t) return;
    t.textContent = msg;
    t.classList.toggle("is-bad", !!bad);
    t.hidden = false;
    window.clearTimeout(toast._tm);
    toast._tm = window.setTimeout(() => { t.hidden = true; }, 3200);
  }

  /* ===== 自选存取 ===== */
  function loadWatch() {
    try {
      const list = JSON.parse(localStorage.getItem(K_WATCH) || "null");
      if (Array.isArray(list) && list.length) return list.slice(0, LIMIT).filter((x) => x && x.sym);
    } catch (_) { /* 坏数据走默认 */ }
    return [...DEFAULTS];
  }
  function saveWatch() {
    try {
      localStorage.setItem(K_WATCH, JSON.stringify(state.watch.slice(0, LIMIT)));
    } catch (_) { toast("浏览器存储不可用，自选不会被保存", true); }
  }
  const inWatch = (sym) => state.watch.some((x) => x.sym === sym);

  /* ===== 左栏 ===== */
  function renderWatch() {
    const box = $("#watchList");
    box.innerHTML = "";
    if (!state.watch.length) {
      box.appendChild(el("div", "ws-empty", "自选空了。上方搜代码或名称加回来。"));
      return;
    }
    state.watch.forEach((w) => {
      const q = state.quotes.get(w.sym);
      const row = el("button", `stk-row${state.current && state.current.sym === w.sym ? " is-on" : ""}`);
      row.type = "button";
      const l = el("div", "stk-row-l");
      l.appendChild(el("span", "stk-row-name", q?.name || w.name || w.sym));
      l.appendChild(el("span", "stk-row-sym", w.sym));
      row.appendChild(l);
      const r = el("div", "stk-row-r");
      if (q) {
        const dir = q.pct > 0 ? "is-up" : q.pct < 0 ? "is-down" : "";
        r.appendChild(el("span", `stk-row-price ${dir}`, fmtNum(q.price)));
        r.appendChild(el("span", `stk-row-pct ${dir}`, `${q.pct > 0 ? "+" : ""}${q.pct.toFixed(2)}%`));
      } else r.appendChild(el("span", "stk-row-pct", "—"));
      row.appendChild(r);
      row.addEventListener("click", () => openStock(w));
      const del = el("span", "stk-row-del", "×");
      del.title = "移出自选";
      del.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.watch = state.watch.filter((x) => x.sym !== w.sym);
        saveWatch();
        if (state.current && state.current.sym === w.sym) state.current = null;
        renderWatch();
      });
      row.appendChild(del);
      box.appendChild(row);
    });
  }
  const fmtNum = (v) => (Math.abs(v) >= 10000 ? v.toFixed(2) : Math.abs(v) >= 100 ? v.toFixed(2) : v.toFixed(3));

  async function refreshQuotes() {
    const syms = state.watch.map((w) => w.sym);
    if (state.current && !syms.includes(state.current.sym)) syms.push(state.current.sym);
    if (!syms.length) return;
    try {
      const list = await D().fetchQuotes(syms);
      state.quotes = new Map(list.map((q) => [q.sym, q]));
      $("#quoteAt").textContent = "更新 " + new Date().toLocaleTimeString("zh-CN", { hour12: false });
    } catch (e) {
      $("#quoteAt").textContent = "刷新失败，保留上次数值";
      if (state.current) toast(`报价失败：${e.message}`, true);
    }
    renderWatch();
    if (state.current) renderHead(state.quotes.get(state.current.sym));
  }

  async function fetchOne(sym) {
    try {
      const list = await D().fetchQuotes([sym]);
      if (list[0]) { state.quotes.set(sym, list[0]); renderWatch(); renderHead(list[0]); }
    } catch (_) { /* 单标的失败留给轮询重试 */ }
  }
  function openStock(w) {
    state.current = { ...w };
    renderWatch();
    renderHead(state.quotes.get(w.sym));
    loadChart();
    if (!state.quotes.get(w.sym)) fetchOne(w.sym);
  }

  /* ===== 报价头 ===== */
  function renderHead(q) {
    const box = $("#stkHead");
    box.innerHTML = "";
    if (!state.current) {
      box.innerHTML = '<div class="ws-empty">左侧选一只，或搜代码 / 名称。</div>';
      return;
    }
    const name = el("div", "sh-name");
    name.appendChild(el("strong", "", q?.name || state.current.name || state.current.sym));
    name.appendChild(el("span", "sh-sym", state.current.sym));
    box.appendChild(name);
    const main = el("div", "sh-main");
    if (q) {
      const dir = q.pct > 0 ? "is-up" : q.pct < 0 ? "is-down" : "";
      main.appendChild(el("div", `sh-price ${dir}`, fmtNum(q.price)));
      main.appendChild(el("div", `sh-chg ${dir}`, `${q.chg > 0 ? "+" : ""}${fmtNum(q.chg)}　${q.pct > 0 ? "+" : ""}${q.pct.toFixed(2)}%`));
    } else main.appendChild(el("div", "sh-price", "—"));
    box.appendChild(main);
    const grid = el("div", "sh-grid");
    const cell = (k, v) => { const c = el("div", "sh-cell"); c.appendChild(el("span", "", k)); c.appendChild(el("b", "", v)); return c; };
    if (q) {
      grid.appendChild(cell("今开", fmtNum(q.open)));
      grid.appendChild(cell("昨收", fmtNum(q.prev)));
      grid.appendChild(cell("最高", fmtNum(q.high)));
      grid.appendChild(cell("最低", fmtNum(q.low)));
      grid.appendChild(cell("成交额", fmtYi(q.turnover)));
      grid.appendChild(cell("振幅", Number.isFinite(q.amp) ? q.amp.toFixed(2) + "%" : "—"));
      grid.appendChild(cell("换手", Number.isFinite(q.turnRate) && q.turnRate ? q.turnRate.toFixed(2) + "%" : "—"));
      grid.appendChild(cell("总市值", q.mcap ? q.mcap.toFixed(1) + " 亿" : "—"));
      grid.appendChild(cell("PE(TTM)", q.pe ? q.pe.toFixed(2) : "—"));
      if (q.time) grid.appendChild(el("div", "sh-cell sh-time", fmtQuoteTime(q.time)));
    }
    box.appendChild(grid);
    const add = el("button", "btn" + (inWatch(state.current.sym) ? " is-dis" : ""), inWatch(state.current.sym) ? "已自选" : "加自选");
    add.type = "button";
    if (!inWatch(state.current.sym)) add.addEventListener("click", () => {
      state.watch.unshift({ sym: state.current.sym, name: q?.name || state.current.name });
      if (state.watch.length > LIMIT) state.watch.length = LIMIT;
      saveWatch();
      renderWatch();
      renderHead(state.quotes.get(state.current.sym));
      refreshQuotes();
    });
    box.appendChild(add);
  }
  const fmtYi = (wan) => (Number.isFinite(wan) && wan ? (wan >= 1e4 ? (wan / 1e4).toFixed(2) + " 亿" : wan.toFixed(0) + " 万") : "—");
  const fmtQuoteTime = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}`;

  /* ===== 主图 ===== */
  async function loadChart() {
    if (!state.current || state.loading) return;
    state.loading = true;
    $("#chartTip").textContent = "加载 K 线…";
    try {
      const d = await D().fetchKline(state.current.sym, state.period, state.period === "minute" ? 250 : 180);
      state.kline = d;
      chart.setData(d, { sub: state.sub });
      $("#chartTip").textContent = "";
    } catch (e) {
      state.kline = null;
      $("#chartTip").textContent = e.message || "K 线加载失败";
    } finally {
      state.loading = false;
    }
    renderPeriods();
  }
  function renderPeriods() {
    const box = $("#periodTabs");
    box.innerHTML = "";
    PERIODS.forEach((p) => {
      const b = el("button", `pub-tab${state.period === p.id ? " is-active" : ""}`, p.label);
      b.type = "button";
      b.addEventListener("click", () => {
        state.period = p.id;
        try { localStorage.setItem(K_PERIOD, p.id); } catch (_) {}
        loadChart();
      });
      box.appendChild(b);
    });
    const sb = $("#subTabs");
    sb.innerHTML = "";
    SUBS.forEach((s) => {
      const b = el("button", `pub-tab${state.sub === s.id ? " is-active" : ""}`, s.label);
      b.type = "button";
      b.addEventListener("click", () => {
        state.sub = s.id;
        try { localStorage.setItem(K_SUB, s.id); } catch (_) {}
        chart.setOpt({ sub: s.id });
        renderPeriods();
      });
      sb.appendChild(b);
    });
  }

  /* ===== 子 tab 分区 ===== */
  function renderViewTabs() {
    const box = $("#viewTabs");
    box.innerHTML = "";
    VIEWS.forEach((v) => {
      const b = el("button", `pub-tab${state.view === v.id ? " is-active" : ""}`, v.label);
      b.type = "button";
      b.setAttribute("role", "tab");
      b.addEventListener("click", () => switchView(v.id));
      box.appendChild(b);
    });
  }
  function switchView(id) {
    if (!VIEWS.some((v) => v.id === id)) id = "quote";
    state.view = id;
    try { localStorage.setItem(K_VIEW, id); } catch (_) {}
    $("#stkBody").hidden = id !== "quote";
    $("#rankView").hidden = id === "quote";
    renderViewTabs();
    if (id === "quote") {
      refreshQuotes();
      if (state.current) chart.redraw();
      else if (state.watch.length) openStock(state.watch[0]);
      return;
    }
    const k = RANK_KINDS[id];
    state.rankSort = (k.sorts && state.rankSort && k.sorts.some((s) => s[0] === state.rankSort)) ? state.rankSort : (k.sorts ? k.sorts[0][0] : "");
    $("#rankMore").hidden = k.src !== "news";
    loadRankView();
  }
  async function loadRankView() {
    const k = RANK_KINDS[state.view];
    if (!k || state.rankBusy) return;
    state.rankBusy = true;
    const box = $("#rankList");
    renderRankSorts(k);
    $("#rankNote").textContent = k.note || "";
    box.innerHTML = "";
    box.appendChild(el("div", "ws-empty", "加载中…"));
    try {
      if (k.src === "pool") {
        const pool = state.view === "rankIndex" ? INDEX_POOL : ETF_POOL;
        const list = await D().fetchQuotes(pool);
        list.sort((a, b) => (b[state.rankSort] || 0) - (a[state.rankSort] || 0));
        renderRankTable(list.map((q) => ({
          sym: q.sym.replace(/^r_/, ""), name: q.name, price: q.price, pct: q.pct,
          sub: sortLabelOf(k, state.rankSort), subVal: subValOf(state.rankSort, q), isNew: false,
        })));
        $("#quoteAt").textContent = "指数/ETF " + new Date().toLocaleTimeString("zh-CN", { hour12: false });
      } else if (k.src === "sina") {
        const list = await D().fetchRank(state.rankSort, 1, 30);
        renderRankTable(list.map((r, i) => ({
          sym: r.sym, name: r.name, price: r.price, pct: r.pct,
          sub: state.rankSort === "turnoverratio" ? "换手 %" : "成交额",
          subVal: state.rankSort === "turnoverratio" ? (r.turnRate || 0).toFixed(2) + "%" : (r.amount / 1e8).toFixed(2) + " 亿",
          isNew: /^N/.test(r.name), no: i + 1,
        })));
      } else {
        const list = await D().fetchNews(state.newsPage);
        box.innerHTML = "";
        list.forEach((x) => {
          const a = el("a", "nw-item");
          a.href = x.url || "#";
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          const top = el("div", "nw-top");
          top.appendChild(el("span", "nw-media", x.media || "东财"));
          top.appendChild(el("span", "", x.time.slice(5, 16)));
          a.appendChild(top);
          a.appendChild(el("h3", "nw-title", x.title));
          if (x.summary && x.summary !== x.title) a.appendChild(el("p", "nw-sum", x.summary));
          box.appendChild(a);
        });
      }
    } catch (e) {
      box.innerHTML = "";
      box.appendChild(el("div", "ws-empty", e.message || "加载失败"));
    } finally {
      state.rankBusy = false;
    }
  }
  const sortLabelOf = (k, key) => ((k.sorts.find((s) => s[0] === key) || [])[1] || key);
  const subValOf = (key, q) => (key === "pct" ? fmtYi(q.turnover) : key === "turnover" ? fmtYi(q.turnover) : key === "mcap" ? (q.mcap ? q.mcap.toFixed(1) + " 亿" : "—") : "—");
  function renderRankSorts(k) {
    const box = $("#rankSortTabs");
    box.innerHTML = "";
    if (!k.sorts) return;
    k.sorts.forEach(([id, label]) => {
      const b = el("button", `pub-tab${state.rankSort === id ? " is-active" : ""}`, label);
      b.type = "button";
      b.addEventListener("click", () => { state.rankSort = id; loadRankView(); });
      box.appendChild(b);
    });
  }
  function renderRankTable(rows) {
    const box = $("#rankList");
    box.innerHTML = "";
    if (!rows.length) { box.appendChild(el("div", "ws-empty", "没有取到榜单数据")); return; }
    const head = el("div", "rk-row rk-head");
    head.appendChild(el("span"));
    head.appendChild(el("span", "", "名称 / 代码"));
    head.appendChild(el("span", "", "现价"));
    head.appendChild(el("span", "", "涨跌幅"));
    head.appendChild(el("span", "", rows[0].sub || ""));
    box.appendChild(head);
    rows.forEach((r, i) => {
      const row = el("button", `rk-row${r.isNew ? " rk-new" : ""}`);
      row.type = "button";
      row.appendChild(el("span", "rk-no", String(r.no || i + 1)));
      const nm = el("div", "rk-name");
      nm.appendChild(el("b", "", r.name));
      nm.appendChild(el("span", "", r.sym));
      row.appendChild(nm);
      const dir = r.pct > 0 ? "is-up" : r.pct < 0 ? "is-down" : "";
      row.appendChild(el("span", `rk-v ${dir}`, fmtNum(r.price)));
      row.appendChild(el("span", `rk-v ${dir}`, `${r.pct > 0 ? "+" : ""}${(+r.pct || 0).toFixed(2)}%`));
      row.appendChild(el("span", "rk-v", r.subVal || "—"));
      row.addEventListener("click", () => { switchView("quote"); openStock({ sym: r.sym, name: r.name }); });
      box.appendChild(row);
    });
  }

  /* ===== 搜索 ===== */
  async function doSearch() {
    const q = $("#searchInput").value.trim();
    const pop = $("#searchPop");
    if (!q) { pop.hidden = true; return; }
    pop.innerHTML = "";
    pop.hidden = false;
    const norm = D().normCode(q);
    const hit = (sym, name, tag) => {
      const it = el("button", "sr-item");
      it.type = "button";
      it.appendChild(el("span", "sr-name", name));
      it.appendChild(el("span", "sr-sym", sym));
      if (tag) it.appendChild(el("span", "sr-tag", tag));
      it.addEventListener("click", () => {
        pop.hidden = true;
        $("#searchInput").value = "";
        openStock({ sym, name });
      });
      pop.appendChild(it);
    };
    if (norm) hit(norm, norm.toUpperCase(), "直接查看");
    try {
      const list = await D().suggest(q);
      if (!list.length && pop.children.length) return;
      if (!list.length && !norm) { pop.innerHTML = '<div class="sr-none">没搜到相关标的</div>'; return; }
      list.forEach((x) => { if (x.sym !== norm) hit(x.sym, x.name, x.type); });
    } catch (e) {
      if (!pop.children.length) { pop.innerHTML = ""; pop.hidden = true; toast(e.message, true); }
    }
  }

  /* ===== AI 解读 ===== */
  function genHint() {
    const box = $("#aiNote");
    const gen = GEN();
    if (!gen) { box.textContent = "文本生成模块未加载"; return; }
    try {
      const p = gen.previewConfig();
      box.textContent = p.ready ? `用「${p.name}」解读（仅基于本页行情，不构成投资建议）` : "未配置文本 API：到「设置 · API设置」添加后点这里才有结果";
    } catch (_) { box.textContent = "未配置文本 API：到「设置 · API设置」添加"; }
  }
  async function aiAnalyze() {
    const gen = GEN();
    const q = state.current && state.quotes.get(state.current.sym);
    const st = chart.stats();
    if (!gen) { toast("文本生成模块未加载", true); return; }
    if (!state.current || !st) { toast("先选一只并等 K 线出来", true); return; }
    const btn = $("#aiBtn");
    state.genBusy = true;
    btn.disabled = true;
    btn.textContent = "分析中…";
    $("#aiOut").innerHTML = "";
    const out = $("#aiOut");
    out.appendChild(el("p", "ai-think", "正在整理行情数据…"));
    const closes = st.closes;
    const n = closes.length;
    const win = closes.slice(-60);
    const ma5 = D().sma(closes, 5)[n - 1];
    const ma20 = D().sma(closes, 20)[n - 1];
    const ma60 = D().sma(closes, 60)[n - 1];
    const mc = D().macd(closes);
    const rs = D().rsi(closes);
    const hi60 = Math.max(...st.rows.slice(-60).map((r) => r[3]));
    const lo60 = Math.min(...st.rows.slice(-60).map((r) => r[4]));
    const facts = [
      `标的：${q?.name || state.current.name}（${state.current.sym}），周期 ${labelOf(state.period)}`,
      q ? `现价 ${q.price}，涨跌 ${q.chg}（${q.pct}%），今开 ${q.open} 最高 ${q.high} 最低 ${q.low}，成交额 ${fmtYi(q.turnover)}，PE ${q.pe || "-"}，总市值 ${q.mcap || "-"} 亿` : "",
      `近60根：区间涨幅 ${(((win[win.length - 1] - win[0]) / win[0]) * 100).toFixed(1)}%，最高 ${hi60}，最低 ${lo60}，末根收盘 ${closes[n - 1]}`,
      `均线 MA5 ${fx(ma5)} / MA20 ${fx(ma20)} / MA60 ${fx(ma60)}（现价相对位置请自行比对）`,
      `MACD DIF ${fx(mc.dif[n - 1])} DEA ${fx(mc.dea[n - 1])} 柱 ${fx(mc.hist[n - 1])}；RSI14 ${fx(rs[n - 1])}`,
      `末根量 ${st.rows[n - 1][5]}，前5根均量 ${fx(st.rows.slice(-6, -1).reduce((a, r) => a + r[5], 0) / 5)}`,
    ].filter(Boolean).join("\n");
    const ctrl = new AbortController();
    state.genCtrl = ctrl;
    try {
      const res = await gen.generate({
        system: "你是严谨的证券数据分析师。用户给你一只股票的行情快照与K线统计（腾讯公开接口口径）。用简体中文输出三段：『走势要点』『技术信号解读』『数据局限与风险』。只描述数据本身；不得给出买入/卖出/持有建议，不得预测目标价；口语、不堆形容词、不写『值得注意的是』这类套话。",
        user: facts,
        signal: ctrl.signal,
        maxTokens: 1200,
        temperature: 0.4,
      });
      out.innerHTML = "";
      const text = String(res.content || "").trim();
      if (!text) { out.appendChild(el("p", "ai-raw", "模型没有返回内容")); return; }
      text.split(/\n+/).forEach((para) => { if (para.trim()) out.appendChild(el("p", "ai-raw", para.trim())); });
      out.appendChild(el("p", "ai-legal", `由「${res.profileName || res.model || "所配模型"}」基于本页数据分析，不构成投资建议。`));
    } catch (e) {
      out.innerHTML = "";
      out.appendChild(el("p", "ai-err", e && e.name === "AbortError" ? "已停止本次解读。" : (e && e.message) || "生成失败"));
    } finally {
      state.genBusy = false;
      btn.disabled = false;
      btn.textContent = "AI 解读";
    }
  }
  const fx = (v) => (v == null ? "-" : (+v).toFixed(2));
  const labelOf = (id) => (PERIODS.find((p) => p.id === id) || {}).label || id;

  /* ===== 轮询 ===== */
  function startPoll() {
    stopPoll();
    state.poll = window.setInterval(() => {
      if (!document.hidden && state.view === "quote" && state.watch.length) refreshQuotes();
    }, 15000);
  }
  function stopPoll() { if (state.poll) window.clearInterval(state.poll); state.poll = 0; }

  /* ===== boot ===== */
  function setupEvents() {
    $("#refreshBtn").addEventListener("click", () => {
      if (state.view === "quote") { refreshQuotes(); if (state.current) loadChart(); return; }
      if (state.view === "news") state.newsPage = 1;
      loadRankView();
    });
    $("#rankMore").addEventListener("click", () => { state.newsPage += 1; loadRankView(); });
    const input = $("#searchInput");
    input.addEventListener("input", () => {
      window.clearTimeout(state.searchTimer);
      state.searchTimer = window.setTimeout(doSearch, 280);
    });
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { window.clearTimeout(state.searchTimer); doSearch(); } });
    document.addEventListener("click", (ev) => {
      if (!ev.target.closest("#searchWrap")) $("#searchPop").hidden = true;
    });
    $("#aiBtn").addEventListener("click", aiAnalyze);
    $("#aiStop").addEventListener("click", () => { if (state.genBusy && state.genCtrl) state.genCtrl.abort(); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshQuotes(); });
    window.addEventListener("beforeunload", stopPoll);
  }

  function boot() {
    state.watch = loadWatch();
    chart = CH().createChart($("#stkCanvas"));
    chart.onRead((r) => {
      const t = $("#hoverRead");
      if (!r) { t.textContent = state.kline ? `悬停看单根数据` : ""; return; }
      const dir = r[2] >= r[1] ? "is-up" : "is-down";
      t.innerHTML = `${r[0]}　开 ${r[1]}　收 <b class="${dir}">${r[2]}</b>　高 ${r[3]}　低 ${r[4]}　量 ${r[5]}`;
    });
    setupEvents();
    renderViewTabs();
    renderWatch();
    renderPeriods();
    renderHead(null);
    genHint();
    if (state.view !== "quote") { switchView(state.view); startPoll(); return; }
    refreshQuotes().then(() => {
      if (state.watch.length) openStock(state.watch[0]);
    });
    startPoll();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
