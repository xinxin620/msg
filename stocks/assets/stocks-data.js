/* stocks-data.js：股票行情数据层（无 DOM，视图见 stocks.js，机制与坑见 docs/stocks.md）。
   只读腾讯公开接口（qt.gtimg.cn / web.ifzq.gtimg.cn / ifzq.gtimg.cn / smartbox），
   报价 GBK → TextDecoder("gbk")；smartbox 无 CORS → script 标签 JSONP。拒绝一律 throw 中文。 */
(() => {
  "use strict";

  const QT_HOST = "https://qt.gtimg.cn/q=";
  const IFZQ = "https://web.ifzq.gtimg.cn/appstock/app";
  const IFZQ_PLAIN = "https://ifzq.gtimg.cn/appstock/app";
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

  async function getJson(url) {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), TIMEOUT);
    try {
      const r = await fetch(url, { signal: ctrl.signal });
      if (!r.ok) throw new Error(`行情服务返回 ${r.status}`);
      return await r.json();
    } catch (e) {
      throw zhErr(e);
    } finally {
      window.clearTimeout(timer);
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
      const d = await getJson(`${IFZQ}/kline/kline?param=${sym},month,,,${count}`);
      return pickRows(d, sym, ["month"], null);
    }
    if (/^m\d+$/.test(period)) {
      const d = await getJson(`${IFZQ_PLAIN}/kline/mkline?param=${sym},${period},,,${count}`);
      return pickRows(d, sym, [period], d?.data?.[sym]?.prec, fmtMinT);
    }
    const d = await getJson(`${IFZQ}/fqkline/get?param=${sym},${period},,,${count},qfq`);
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
    const d = await getJson(`${IFZQ}/minute/query?code=${sym}`);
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

  window.__MS_STOCKS__ = { normCode, fetchQuotes, fetchKline, fetchMinute, suggest, sma, ema, macd, rsi };
})();
