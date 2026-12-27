/* stocks-chart.js：canvas K线/分时引擎（数据层 stocks-data.js，口径见 docs/stocks.md）。
   红涨绿跌（A股惯例，刻意反用 --danger/--success）；devicePixelRatio 缩放防高分屏糊线。
   用法：const ch = createChart(canvas); ch.setData({rows,prevClose,intraday}, {sub:"macd|rsi|vol|none"}); */
(() => {
  "use strict";

  const C = {
    up: "#e54d42", down: "#168a5b", grid: "#e6e3df", axis: "#9a9792",
    text: "#555", cross: "#2171cc", ma: ["#b26b00", "#2171cc", "#8a5cd6", "#1a9e9e"],
  };

  function createChart(canvas) {
    const ctx = canvas.getContext("2d");
    let data = null, opt = { sub: "vol" }, hover = -1, geo = null;
    const font = '11px "Microsoft YaHei UI", "Segoe UI", sans-serif';

    function fit() {
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return null;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { w, h };
    }

    function draw() {
      const box = fit();
      if (!box || !data || !data.rows.length) return;
      const { w, h } = box;
      ctx.clearRect(0, 0, w, h);
      const padL = 8, padR = 56, padT = 8, padB = 20, gap = 6;
      const subH = opt.sub === "none" ? 0 : Math.round(h * 0.22);
      const mainH = h - padT - padB - subH - (subH ? gap : 0);
      const rows = data.rows, n = rows.length;
      const plotW = w - padL - padR;
      const step = plotW / n;
      const bw = Math.max(1, Math.min(13, step * 0.62));

      let lo = Infinity, hi = -Infinity;
      const closes = rows.map((r) => r[2]);
      const mas = [5, 10, 20, 60].map((p) => ({ p, vals: smaArr(closes, p) }));
      for (const r of rows) { lo = Math.min(lo, r[4]); hi = Math.max(hi, r[3]); }
      for (const m of mas) for (const v of m.vals) if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      if (data.prevClose) { lo = Math.min(lo, data.prevClose); hi = Math.max(hi, data.prevClose); }
      const pad = (hi - lo || hi || 1) * 0.05;
      lo -= pad; hi += pad;
      const y = (v) => padT + mainH - ((v - lo) / (hi - lo)) * mainH;
      const x = (i) => padL + step * (i + 0.5);

      // 横向网格 + 右侧刻度
      ctx.font = font; ctx.textBaseline = "middle";
      const ticks = 4;
      for (let i = 0; i <= ticks; i++) {
        const v = lo + ((hi - lo) * i) / ticks;
        const yy = Math.round(y(v)) + 0.5;
        ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(w - padR, yy); ctx.stroke();
        ctx.fillStyle = C.axis; ctx.textAlign = "left";
        ctx.fillText(fmtPrice(v), w - padR + 5, yy);
      }
      // 昨收虚线
      if (data.prevClose && data.prevClose > lo && data.prevClose < hi) {
        ctx.setLineDash([4, 4]); ctx.strokeStyle = C.axis;
        ctx.beginPath(); ctx.moveTo(padL, y(data.prevClose)); ctx.lineTo(w - padR, y(data.prevClose)); ctx.stroke();
        ctx.setLineDash([]);
      }

      if (data.intraday) drawLine(rows, x, y, padL, w - padR, padT + mainH, lo, hi, closes);
      else drawCandles(rows, x, y, bw, step, padT, mainH);

      // 主图均线（分时只画 MA30 等价线，K线画 4 条）
      if (!data.intraday) {
        for (let k = 0; k < mas.length; k++) {
          ctx.strokeStyle = C.ma[k]; ctx.lineWidth = 1.2; ctx.beginPath();
          let started = false;
          mas[k].vals.forEach((v, i) => {
            if (v == null) return;
            const px = x(i), py = y(v);
            if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
          });
          if (started) ctx.stroke();
        }
      }

      // 时间轴
      ctx.fillStyle = C.axis; ctx.textAlign = "center"; ctx.textBaseline = "top";
      const labelMax = Math.max(2, Math.floor(plotW / 90));
      for (let k = 0; k < labelMax; k++) {
        const i = Math.round(((n - 1) * k) / (labelMax - 1 || 1));
        ctx.fillText(rows[i][0], Math.min(w - padR - 20, Math.max(padL + 20, x(i))), h - padB + 5);
      }

      if (opt.sub !== "none") drawSub(rows, closes, padL, plotW, padT + mainH + gap, subH, step, x);

      // 十字光标 + 读数
      if (hover >= 0 && hover < n) {
        const r = rows[hover], px = Math.round(x(hover)) + 0.5;
        ctx.strokeStyle = C.cross; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(px, padT); ctx.lineTo(px, h - padB); ctx.stroke();
        ctx.setLineDash([]);
        const py = Math.round(y(r[2])) + 0.5;
        ctx.beginPath(); ctx.moveTo(padL, py); ctx.lineTo(w - padR, py); ctx.stroke();
        ctx.fillStyle = C.cross;
        ctx.fillRect(w - padR + 1, py - 8, padR - 2, 16);
        ctx.fillStyle = "#fff"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
        ctx.fillText(fmtPrice(r[2]), w - padR + 5, py);
      }
      geo = { padL, padR, step, n, w, h, plotW };
    }

    function drawCandles(rows, x, y, bw, step, padT, mainH) {
      for (let i = 0; i < rows.length; i++) {
        const [, o, c, hh, ll] = rows[i];
        const up = c >= o;
        ctx.strokeStyle = ctx.fillStyle = up ? C.up : C.down;
        const cx = Math.round(x(i)) + 0.5;
        ctx.beginPath(); ctx.moveTo(cx, y(hh)); ctx.lineTo(cx, y(ll)); ctx.stroke();
        const top = y(Math.max(o, c)), bot = y(Math.min(o, c));
        const hgt = Math.max(1, bot - top);
        if (bw <= 1.6) ctx.fillRect(cx - 0.5, top, 1, hgt);
        else if (up) { ctx.lineWidth = 1; ctx.strokeRect(cx - bw / 2, top, bw, hgt); ctx.fillStyle = "#fff"; ctx.fillRect(cx - bw / 2 + 0.5, top + 0.5, bw - 1, Math.max(0, hgt - 1)); ctx.fillStyle = C.up; }
        else ctx.fillRect(cx - bw / 2, top, bw, hgt);
      }
    }

    function drawLine(rows, x, y, left, right, bottom, lo, hi, closes) {
      const grd = ctx.createLinearGradient(0, y(hi), 0, bottom);
      grd.addColorStop(0, "rgba(33,113,204,0.18)"); grd.addColorStop(1, "rgba(33,113,204,0.02)");
      ctx.beginPath();
      rows.forEach((r, i) => (i ? ctx.lineTo(x(i), y(r[2])) : ctx.moveTo(x(i), y(r[2]))));
      ctx.strokeStyle = C.cross; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.lineTo(x(rows.length - 1), bottom); ctx.lineTo(x(0), bottom); ctx.closePath();
      ctx.fillStyle = grd; ctx.fill();
      // 分时均价格线
      let cum = 0, cumV = 0;
      ctx.beginPath();
      rows.forEach((r, i) => {
        cum += r[2] * (r[5] || 1); cumV += r[5] || 1;
        const avg = cum / cumV;
        i ? ctx.lineTo(x(i), y(avg)) : ctx.moveTo(x(i), y(avg));
      });
      ctx.strokeStyle = "#b26b00"; ctx.lineWidth = 1; ctx.stroke();
    }

    function drawSub(rows, closes, padL, plotW, top, subH, step, x) {
      const n = rows.length, mid = top + subH / 2;
      ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(padL, mid); ctx.lineTo(padL + plotW, mid); ctx.stroke();
      let band = null;
      if (opt.sub === "vol") {
        const vmax = Math.max(...rows.map((r) => r[5]), 1);
        for (let i = 0; i < n; i++) {
          const hgt = (rows[i][5] / vmax) * (subH - 4);
          ctx.fillStyle = rows[i][2] >= rows[i][1] ? C.up : C.down;
          ctx.fillRect(x(i) - Math.max(1, step * 0.3), top + subH - hgt, Math.max(1, step * 0.6), hgt);
        }
        band = { label: "成交量", text: fmtVol(rows[n - 1][5]) };
      } else if (opt.sub === "macd") {
        band = drawMacd(closes, x, top, subH, step);
      } else if (opt.sub === "rsi") {
        band = drawRsi(closes, x, top, subH);
      }
      if (band) { ctx.fillStyle = C.axis; ctx.textAlign = "left"; ctx.textBaseline = "top"; ctx.font = font; ctx.fillText(band.label, padL + 2, top + 2); }
    }

    function drawMacd(closes, x, top, subH, step) {
      const { dif, dea, hist } = MACD(closes);
      const nums = [...dif, ...dea, ...hist].filter((v) => v != null);
      const amax = Math.max(1e-9, ...nums.map(Math.abs));
      const y = (v) => top + subH / 2 - (v / amax) * (subH / 2 - 3);
      for (let i = 0; i < hist.length; i++) {
        if (hist[i] == null) continue;
        ctx.fillStyle = hist[i] >= 0 ? C.up : C.down;
        const yy = y(hist[i]);
        ctx.fillRect(x(i) - Math.max(1, step * 0.3), Math.min(yy, top + subH / 2), Math.max(1, step * 0.6), Math.abs(yy - (top + subH / 2)) || 1);
      }
      line(dif, C.ma[0]); line(dea, C.ma[1]);
      function line(arr, colr) {
        ctx.strokeStyle = colr; ctx.lineWidth = 1.1; ctx.beginPath();
        let st = false;
        arr.forEach((v, i) => { if (v == null) return; st ? ctx.lineTo(x(i), y(v)) : (ctx.moveTo(x(i), y(v)), st = true); });
        ctx.stroke();
      }
      const li = hist.length - 1;
      return { label: `MACD(12,26,9) DIF ${fmt2(dif[li])} DEA ${fmt2(dea[li])} 柱 ${fmt2(hist[li])}` };
    }

    function drawRsi(closes, x, top, subH) {
      const vals = RSI(closes);
      const y = (v) => top + subH - (v / 100) * subH;
      ctx.strokeStyle = C.grid;
      [70, 30].forEach((lv) => { ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(x(0), y(lv)); ctx.lineTo(x(closes.length - 1), y(lv)); ctx.stroke(); ctx.setLineDash([]); });
      ctx.strokeStyle = C.ma[1]; ctx.lineWidth = 1.2; ctx.beginPath();
      vals.forEach((v, i) => { if (v == null) return; i && vals[i - 1] != null ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)); });
      ctx.stroke();
      const last = vals[vals.length - 1];
      return { label: `RSI(14) ${last == null ? "-" : fmt2(last)}` };
    }

    // 复用数据层的窗口（避免重复实现）——注入
    const S = () => window.__MS_STOCKS__;
    const smaArr = (v, p) => (S() ? S().sma(v, p) : v.map(() => null));
    const MACD = (v) => S().macd(v);
    const RSI = (v) => S().rsi(v);

    function fmtPrice(v) { return Math.abs(v) >= 10000 ? (v / 10000).toFixed(2) + "万" : Math.abs(v) >= 100 ? v.toFixed(2) : v.toFixed(3); }
    const fmt2 = (v) => (v == null ? "-" : v.toFixed(2));
    function fmtVol(v) {
      if (!Number.isFinite(v)) return "-";
      if (v >= 1e8) return (v / 1e8).toFixed(2) + "亿";
      if (v >= 1e4) return (v / 1e4).toFixed(1) + "万";
      return String(Math.round(v));
    }

    function onMove(ev) {
      if (!geo) return;
      const rc = canvas.getBoundingClientRect();
      const px = ev.clientX - rc.left;
      const i = Math.floor((px - geo.padL) / geo.step);
      const next = i >= 0 && i < geo.n ? i : -1;
      if (next !== hover) { hover = next; draw(); }
      if (hover >= 0 && listeners.read) listeners.read(data.rows[hover]);
    }
    const listeners = {};
    canvas.addEventListener("mousemove", onMove);
    canvas.addEventListener("mouseleave", () => { hover = -1; draw(); if (listeners.read) listeners.read(null); });
    window.addEventListener("resize", draw);

    return {
      setData(d, o) { data = d; opt = { ...opt, ...o }; hover = -1; draw(); },
      setOpt(o) { opt = { ...opt, ...o }; draw(); },
      onRead(fn) { listeners.read = fn; },
      redraw: draw,
      last() { return data && data.rows ? data.rows[data.rows.length - 1] : null; },
      stats() {
        if (!data) return null;
        const closes = data.rows.map((r) => r[2]);
        return { closes, rows: data.rows, prevClose: data.prevClose };
      },
    };
  }

  window.__MS_STOCKS_CHART__ = { createChart };
})();
