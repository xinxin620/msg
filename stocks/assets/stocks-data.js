/* stocks-data.js：股票行情数据层（无 DOM，视图见 stocks.js，机制与坑见 docs/stocks.md）。
   只读公开接口：腾讯 qt/ifzq（报价、K线、联想，GBK 或 JSONP）+ 新浪 Market_Center（A股榜单，已转义 JSON）
   + 东财 np-listapi（要闻，须带 req_trace）。拒绝一律 throw 中文。 */
(() => {
  "use strict";

  const QT_HOST = "https://qt.gtimg.cn/q=";
  const IFZQ = "https://web.ifzq.gtimg.cn/appstock/app";
  const IFZQ_PLAIN = "https://ifzq.gtimg.cn/appstock/app";
  const SINA_RANK = "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData";
  const EM_NEWS = "https://np-listapi.eastmoney.com/comm/web/getNewsByColumns";
  const TIMEOUT = 12000;

  // 纯数字按首位猜市场（A股习惯）；已带前缀（sh/sz/bj/hk/us）原样返回
  function normCode(raw) {
    const c = String(raw || "").trim().toLowerCase();
    if (/^(sh|sz|bj|hk)\d{5,6}$/.test(c)) return c;
    if (/^us[a-z0-9.\-_]{1,10}$/.test(c)) return c;
    if (/^\d{6}$/.test(c)) {
      const h = c[0];
      return (["6", "5", "9"].includes(h) ? "sh" : ["4", "8"].includes(h) ? "bj" : "sz") + c;
    }
    return "";
  }

  // 网络层错误一律收口成中文（页面 toast 直接显示 e.message）
  const zhErr = (e) => {
    if (e && e.name === "AbortError") return new Error("行情请求超时");
    if (e instanceof TypeError) return new Error("无法连接行情服务（网络不可达或被拦截）");
    return e instanceof Error ? e : new Error("行情请求失败");
  };

  async function getJson(url, init) {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), TIMEOUT);
    try {
      const r = await fetch(url, { ...init, signal: ctrl.signal });
      if (!r.ok) throw new Error(`行情服务返回 ${r.status}`);
      return await r.json();
    } catch (e) {
      throw zhErr(e);
    } finally {
      window.clearTimeout(timer);
    }
  }
  // web.ifzq 有时对浏览器直连掐连接（本机代理拦截，curl 正常）→ 同路径裸域 ifzq 重试，数据一致
  async function getJsonK(url) {
    try { return await getJson(url); }
    catch (e) {
      const alt = url.replace("://web.ifzq.", "://ifzq.");
      if (alt === url) throw e;
      try { return await getJson(alt); } catch (_) { throw e; }
    }
  }

  // 批量实时报价。qt 返回 GBK 文本 v_sh600519="1~名称~…";（多行）。下标含义见 docs/stocks.md。
  async function fetchQuotes(codes) {
    const list = (codes || []).filter(Boolean);
    if (!list.length) return [];
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), TIMEOUT);
    let txt = "";
    try {
      const r = await fetch(QT_HOST + list.join(","), { signal: ctrl.signal });
      if (!r.ok) throw new Error(`报价服务返回 ${r.status}`);
      const buf = await r.arrayBuffer();
      try {
        txt = new TextDecoder("gbk").decode(buf);
      } catch (_) {
        throw new Error("浏览器不支持 GBK 解码，无法读腾讯行情");
      }
    } catch (e) {
      throw zhErr(e);
    } finally {
      window.clearTimeout(timer);
    }
    const out = [];
    for (const m of txt.matchAll(/v_(\w+)="([^"]*)"/g)) {
      const f = m[2].split("~");
      if (f.length < 40) continue;
      const p = (i) => parseFloat(f[i]);
      const price = p(3);
      const prev = p(4);
      if (!(price > 0)) continue;
      const chg = Number.isFinite(p(31)) ? p(31) : price - prev;
      const pct = Number.isFinite(p(32)) ? p(32) : prev ? (chg / prev) * 100 : 0;
      out.push({
        sym: m[1], name: f[1], price, prev, open: p(5), high: p(33), low: p(34),
        vol: p(6), turnover: p(37), pct, chg, time: f[30] || "",
        pe: p(39), pb: p(46), mcap: p(44), amp: p(43), turnRate: p(38),
      });
    }
    if (!out.length && list.length) throw new Error("报价返回为空（代码可能不存在或已退市）");
    return out;
  }

  // K线：day/week 前复权；month 用不复权（实测 qfqmonth 早年出负值）；m5/m15/m30/m60 走 mkline。
  // 返回 { rows:[[t,o,c,h,l,vol]], prevClose }，t 为显示用时间文本。
  async function fetchKline(sym, period, count = 160) {
    if (period === "minute") return fetchMinute(sym);
    if (period === "month") {
      const d = await getJsonK(`${IFZQ}/kline/kline?param=${sym},month,,,${count}`);
      return pickRows(d, sym, ["month"], null);
    }
    if (/^m\d+$/.test(period)) {
      const d = await getJson(`${IFZQ_PLAIN}/kline/mkline?param=${sym},${period},,,${count}`);
      return pickRows(d, sym, [period], d?.data?.[sym]?.prec, fmtMinT);
    }
    const d = await getJsonK(`${IFZQ}/fqkline/get?param=${sym},${period},,,${count},qfq`);
    return pickRows(d, sym, [`qfq${period}`, period], null);
  }

  function pickRows(d, sym, keys, prec, mapT) {
    const node = (d && d.data && d.data[sym]) || {};
    let raw = [];
    for (const k of keys) { if (Array.isArray(node[k])) { raw = node[k]; break; } }
    const rows = raw.map((r) => {
      const t = mapT ? mapT(String(r[0])) : String(r[0]);
      return [t, +r[1], +r[2], +r[3], +r[4], +r[5] || 0];
    }).filter((r) => Number.isFinite(r[1]) && Number.isFinite(r[2]) && r[1] > 0 && r[2] > 0);
    if (!rows.length) throw new Error("该标的没有取到 K 线数据");
    return { rows, prevClose: prec != null ? +prec : null };
  }
  const fmtMinT = (s) => `${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}`;

  // 分时：minute/query 的 data 行 = "0930 3577.83 量 额"；昨收取 qt 第 5 项（下标 4）
  async function fetchMinute(sym) {
    const d = await getJsonK(`${IFZQ}/minute/query?code=${sym}`);
    const node = (d && d.data && d.data[sym]) || {};
    const lines = (node.data && node.data.data) || [];
    const qt = (node.qt && node.qt[sym]) || [];
    const rows = [];
    for (const ln of lines) {
      const p = ln.split(/\s+/);
      if (p.length < 2) continue;
      const price = +p[1];
      if (!Number.isFinite(price) || price <= 0) continue;
      rows.push([`${p[0].slice(0, 2)}:${p[0].slice(2)}`, price, price, price, price, +p[2] || 0]);
    }
    if (!rows.length) throw new Error("没有分时数据（可能休市日或代码无效）");
    return { rows, prevClose: +qt[4] || null, intraday: true };
  }

  // 批量日K（选股用）：并发限流 + 退避重试（腾讯被限流时成批缺 CORS 头，退避要撑过 1~2s 级抖动）；
  // failFast：首批就大面积失败＝已触发限流封禁，早停不再空耗。单只最终失败记 null。onProg(done,total,fails)
  async function fetchKlineBatch(syms, count = 70, concurrency = 4, onProg, failFast) {
    const out = new Map();
    let done = 0, fails = 0, next = 0, stop = false;
    async function worker(lane) {
      await new Promise((r) => setTimeout(r, lane * 120)); // 错开起跑，压瞬时并发
      while (!stop && next < syms.length) {
        const sym = syms[next++];
        let got = null;
        for (let t = 0; t < 3 && !got; t++) {
          try { got = await fetchKline(sym, "day", count); }
          catch (_) { await new Promise((r) => setTimeout(r, 900 * (t + 1))); }
        }
        out.set(sym, got);
        if (!got) fails++;
        done++;
        if (onProg) onProg(done, syms.length, fails);
        if (failFast && done >= failFast.head && fails >= failFast.head * 0.6) stop = true;
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, syms.length) }, (_, i) => worker(i)));
    return out;
  }

  // smartbox 联想：无 CORS，返回是 JS 赋值语句 v_hint="sh~600519~贵州茅台~gzmt~GP-A^…"，用 script 标签执行。
  function suggest(q) {
    return new Promise((resolve, reject) => {
      const kw = String(q || "").trim();
      if (!kw) { resolve([]); return; }
      const s = document.createElement("script");
      let done = false;
      const finish = (list) => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        delete window.v_hint;
        s.remove();
        resolve(list);
      };
      const timer = window.setTimeout(() => finish(rejectDone()), 6000);
      const rejectDone = () => { reject(new Error("搜索超时（行情搜索不可达）")); return []; };
      s.onerror = () => finish(rejectDone());
      s.src = `https://smartbox.gtimg.cn/s3/?v=2&t=all&q=${encodeURIComponent(kw)}`;
      s.onload = () => {
        const raw = window.v_hint;
        if (!raw || raw === "N") { finish([]); return; }
        const seen = new Set();
        const out = [];
        for (const seg of String(raw).split("^")) {
          const f = seg.split("~");
          if (f.length < 3) continue;
          const sym = f[0] + f[1];
          if (seen.has(sym)) continue;
          seen.add(sym);
          out.push({ sym, market: f[0], code: f[1], name: f[2], type: f[4] || "" });
          if (out.length >= 12) break;
        }
        finish(out);
      };
      document.head.appendChild(s);
    });
  }

  /* ===== A股榜单（新浪 Market_Center：已转义 JSON 数组，CORS * 实测） =====
     sort：changepercent 涨幅 / amount 成交额 / turnoverratio 换手 / volume 量。字段已实测。 */
  async function fetchRank(sort, page = 1, num = 30) {
    const u = `${SINA_RANK}?page=${page}&num=${num}&sort=${sort}&asc=0&node=hs_a`;
    const txt = await fetchText(u);
    let arr;
    try { arr = JSON.parse(txt); } catch (_) { throw new Error("榜单解析失败（新浪返回异常）"); }
    if (!Array.isArray(arr)) throw new Error("榜单返回为空（可能限流，稍后重试）");
    return arr.map((r) => ({
      sym: r.symbol, code: r.code, name: r.name,
      price: +r.trade, pct: +r.changepercent, chg: +r.pricechange,
      amount: +r.amount, vol: +r.volume, turnRate: +r.turnoverratio,
      high: +r.high, low: +r.low, open: +r.open, time: r.ticktime || "",
    }));
  }
  async function fetchText(url) {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), TIMEOUT);
    try {
      const r = await fetch(url, { signal: ctrl.signal });
      if (!r.ok) throw new Error(`榜单服务返回 ${r.status}`);
      return await r.text();
    } catch (e) { throw zhErr(e); } finally { window.clearTimeout(timer); }
  }

  /* ===== 要闻（东财 np-listapi：column=350 要闻，req_trace 必填；单条含 title/summary/showTime/uniqueUrl） ===== */
  async function fetchNews(page = 1, size = 14) {
    const u = `${EM_NEWS}?client=web&biz=web_news_col&column=350&order=1&page_index=${page}&page_size=${size}&req_trace=${Date.now()}`;
    // 东财 EdgeOne 对带 Referer 的跨站请求回 567（本机 curl 实证），故抹掉 Referer
    const d = await getJson(u, { referrerPolicy: "no-referrer" });
    const list = (d && d.data && d.data.list) || [];
    if (!list.length) throw new Error("新闻返回为空（接口可能限流）");
    return list.map((x) => ({
      title: x.title || "", summary: String(x.summary || "").slice(0, 160),
      time: x.showTime || "", media: x.mediaName || "", url: x.uniqueUrl || x.url || "",
    }));
  }

  /* ===== 指标（纯函数，输入 close 数组） ===== */
  function sma(vals, n) {
    const out = new Array(vals.length).fill(null);
    let sum = 0;
    for (let i = 0; i < vals.length; i++) {
      sum += vals[i];
      if (i >= n) sum -= vals[i - n];
      if (i >= n - 1) out[i] = sum / n;
    }
    return out;
  }
  function ema(vals, n) {
    const out = new Array(vals.length).fill(null);
    const k = 2 / (n + 1);
    let prev = null;
    for (let i = 0; i < vals.length; i++) {
      prev = prev == null ? vals[i] : vals[i] * k + prev * (1 - k);
      out[i] = i >= n - 1 ? prev : null;
    }
    return out;
  }
  function macd(vals, fast = 12, slow = 26, sig = 9) {
    const ef = ema(vals, fast), es = ema(vals, slow);
    const dif = vals.map((_, i) => (ef[i] == null || es[i] == null ? null : ef[i] - es[i]));
    const valid = dif.map((v) => (v == null ? 0 : v));
    const deaRaw = ema(valid, sig);
    const dea = deaRaw.map((v, i) => (dif[i] == null ? null : v));
    const hist = dif.map((v, i) => (v == null || dea[i] == null ? null : (v - dea[i]) * 2));
    return { dif, dea, hist };
  }
  function rsi(vals, n = 14) {
    const out = new Array(vals.length).fill(null);
    let ag = 0, al = 0;
    for (let i = 1; i < vals.length; i++) {
      const ch = vals[i] - vals[i - 1];
      const g = Math.max(ch, 0), l = Math.max(-ch, 0);
      if (i <= n) { ag += g / n; al += l / n; }
      else { ag = (ag * (n - 1) + g) / n; al = (al * (n - 1) + l) / n; }
      if (i >= n) out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }
    return out;
  }

  window.__MS_STOCKS__ = { normCode, fetchQuotes, fetchKline, fetchKlineBatch, fetchMinute, suggest, fetchRank, fetchNews, sma, ema, macd, rsi };
})();
