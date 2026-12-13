// 輕量 SVG 圖表：折線（含十字準線＋提示框）、狀態時間軸。不依賴任何外部函式庫。
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };
const pad2 = n => String(n).padStart(2, '0');
export const fmtTime = (t, span) => {
  const d = new Date(t);
  if (span > 2 * 86400000) return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}時`;
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
function niceTicks(min, max, n = 4) {
  const span = max - min || 1, step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= step0) || mag * 10;
  const out = []; for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}
function timeTicks(t0, t1, width) {
  const span = t1 - t0, want = Math.max(2, Math.floor(width / 90));
  const steps = [5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1440, 2880].map(m => m * 60000);
  const step = steps.find(s => span / s <= want) || steps[steps.length - 1];
  const tz = new Date(t0).getTimezoneOffset() * 60000;
  const out = []; for (let t = Math.ceil((t0 - tz) / step) * step + tz; t <= t1; t += step) out.push(t);
  return out;
}

export function lineChart(box, opt) {
  box.innerHTML = '';
  box.classList.add('chart');
  const W = Math.max(260, box.clientWidth || 600), H = opt.height || 180;
  const m = { l: 40, r: 14, t: 12, b: 24 };
  const pts = opt.points || [];
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': opt.label || '' }, box);
  const [t0, t1] = opt.xDomain || (pts.length ? [pts[0][0], pts[pts.length - 1][0]] : [Date.now() - 3600000, Date.now()]);
  if (!pts.length) {
    const tx = el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'chart-empty' }, svg);
    tx.textContent = opt.empty || '還沒有資料';
    return;
  }
  let lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1]));
  for (const th of opt.thresholds || []) { lo = Math.min(lo, th.v); hi = Math.max(hi, th.v); }
  const padY = Math.max((hi - lo) * 0.15, opt.minSpan || 1);
  lo = opt.floor !== undefined ? Math.max(opt.floor, lo - padY) : lo - padY; hi = hi + padY;
  const x = t => m.l + (t - t0) / Math.max(1, t1 - t0) * (W - m.l - m.r);
  const y = v => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
  // 格線與座標（安靜的灰色）
  for (const v of niceTicks(lo, hi, 3)) {
    el('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), class: 'grid' }, svg);
    const tx = el('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'axis' }, svg); tx.textContent = (+v.toFixed(1)).toString();
  }
  for (const t of timeTicks(t0, t1, W - m.l - m.r)) {
    const tx = el('text', { x: x(t), y: H - 6, 'text-anchor': 'middle', class: 'axis' }, svg); tx.textContent = fmtTime(t, t1 - t0);
  }
  // 門檻線（規則的觸發值）
  // 門檻標籤：兩條線太近時，第二個標籤改放到線的下方，避免疊字
  const ths = [...(opt.thresholds || [])].sort((a, b) => b.v - a.v);
  let lastY = -99;
  for (const th of ths) {
    el('line', { x1: m.l, x2: W - m.r, y1: y(th.v), y2: y(th.v), class: 'threshold' }, svg);
    const below = y(th.v) - lastY < 16;
    const tx = el('text', { x: W - m.r - 2, y: below ? y(th.v) + 13 : y(th.v) - 4, 'text-anchor': 'end', class: 'threshold-label' }, svg); tx.textContent = th.label;
    lastY = y(th.v);
  }
  // 面積＋線
  const gid = 'g' + Math.random().toString(36).slice(2);
  const defs = el('defs', {}, svg); const lg = el('linearGradient', { id: gid, x1: 0, x2: 0, y1: 0, y2: 1 }, defs);
  el('stop', { offset: '0%', 'stop-color': opt.color, 'stop-opacity': 0.22 }, lg); el('stop', { offset: '100%', 'stop-color': opt.color, 'stop-opacity': 0 }, lg);
  const segs = []; let cur = [];
  const gap = opt.gap || Infinity;                           // 中間斷掉太久（App 沒開）就不要連線
  pts.forEach((p, i) => { if (i && p[0] - pts[i - 1][0] > gap) { segs.push(cur); cur = []; } cur.push(p); });
  segs.push(cur);
  for (const s of segs) {
    if (!s.length) continue;
    const step = opt.step;
    let d = '';
    s.forEach((p, i) => { d += (i ? (step ? `H${x(p[0])}V${y(p[1])}` : `L${x(p[0])},${y(p[1])}`) : `M${x(p[0])},${y(p[1])}`); });
    el('path', { d: d + `V${H - m.b}H${x(s[0][0])}Z`, fill: `url(#${gid})` }, svg);
    el('path', { d, fill: 'none', stroke: opt.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
  }
  const last = pts[pts.length - 1];
  el('circle', { cx: x(last[0]), cy: y(last[1]), r: 4, fill: opt.color, stroke: 'var(--card)', 'stroke-width': 2 }, svg);
  // 十字準線＋提示框
  const cross = el('line', { y1: m.t, y2: H - m.b, class: 'crosshair', visibility: 'hidden' }, svg);
  const dot = el('circle', { r: 5, fill: opt.color, stroke: 'var(--card)', 'stroke-width': 2, visibility: 'hidden' }, svg);
  const tip = document.createElement('div'); tip.className = 'chart-tip'; tip.hidden = true; box.appendChild(tip);
  const hit = el('rect', { x: m.l, y: 0, width: W - m.l - m.r, height: H, fill: 'transparent' }, svg);
  const move = (ev) => {
    const r = svg.getBoundingClientRect(); const px = (ev.clientX - r.left) * (W / r.width);
    const tt = t0 + (px - m.l) / (W - m.l - m.r) * (t1 - t0);
    let best = pts[0]; for (const p of pts) if (Math.abs(p[0] - tt) < Math.abs(best[0] - tt)) best = p;
    cross.setAttribute('x1', x(best[0])); cross.setAttribute('x2', x(best[0])); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x(best[0])); dot.setAttribute('cy', y(best[1])); dot.setAttribute('visibility', 'visible');
    tip.hidden = false; tip.innerHTML = `<b>${(+best[1].toFixed(opt.decimals ?? 1))}${opt.unit || ''}</b><span>${fmtTime(best[0], 0)}</span>`;
    const left = x(best[0]) / W * r.width; tip.style.left = Math.min(Math.max(left, 50), r.width - 50) + 'px';
  };
  const leave = () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  hit.addEventListener('pointermove', move); hit.addEventListener('pointerdown', move); hit.addEventListener('pointerleave', leave);
}

// 狀態時間軸：每一列一個裝置/感測器，色塊＝那段時間是「開／有人／門開」
export function timeline(box, opt) {
  box.innerHTML = ''; box.classList.add('chart');
  const W = Math.max(260, box.clientWidth || 600), rowH = 26, m = { l: 74, r: 14, t: 6, b: 24 };
  const H = m.t + opt.rows.length * rowH + m.b;
  const [t0, t1] = opt.xDomain;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': '裝置狀態時間軸' }, box);
  const x = t => m.l + (Math.min(Math.max(t, t0), t1) - t0) / Math.max(1, t1 - t0) * (W - m.l - m.r);
  const tip = document.createElement('div'); tip.className = 'chart-tip'; tip.hidden = true; box.appendChild(tip);
  opt.rows.forEach((row, i) => {
    const yy = m.t + i * rowH;
    const lb = el('text', { x: 0, y: yy + rowH / 2 + 4, class: 'axis row-label' }, svg); lb.textContent = row.label;
    el('rect', { x: m.l, y: yy + 5, width: W - m.l - m.r, height: rowH - 10, rx: 4, class: 'track' }, svg);
    for (const sg of row.segments) {
      const x0 = x(sg[0]), x1 = Math.max(x(sg[1]), x0 + 2);
      const r = el('rect', { x: x0, y: yy + 5, width: x1 - x0, height: rowH - 10, rx: 4, fill: row.color, opacity: sg[2] === true || sg[2] >= 1 ? (row.fade ? Math.max(0.35, Math.min(1, sg[2] / 100)) : 1) : 0.5 }, svg);
      const show = (ev) => {
        const b = svg.getBoundingClientRect();
        tip.hidden = false; tip.innerHTML = `<b>${row.label}：${row.fmt ? row.fmt(sg[2]) : '開'}</b><span>${fmtTime(sg[0], 0)}–${fmtTime(sg[1], 0)}</span>`;
        tip.style.left = Math.min(Math.max(ev.clientX - b.left, 60), b.width - 60) + 'px';
      };
      r.addEventListener('pointerenter', show); r.addEventListener('pointerdown', show);
      r.addEventListener('pointerleave', () => tip.hidden = true);
    }
  });
  for (const t of timeTicks(t0, t1, W - m.l - m.r)) {
    const tx = el('text', { x: x(t), y: H - 6, 'text-anchor': 'middle', class: 'axis' }, svg); tx.textContent = fmtTime(t, t1 - t0);
  }
}

// 首頁小走勢線
export function sparkline(box, pts, color) {
  box.innerHTML = '';
  if (pts.length < 2) return;
  const W = 120, H = 34;
  const lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1])), sp = Math.max(hi - lo, 0.5);
  const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, box);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${((p[0] - t0) / Math.max(1, t1 - t0) * (W - 4) + 2).toFixed(1)},${(H - 3 - (p[1] - lo) / sp * (H - 6)).toFixed(1)}`).join('');
  el('path', { d, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' }, svg);
}
