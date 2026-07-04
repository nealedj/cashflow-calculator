/* Lightweight SVG charts: stacked bars, stacked area, percentile fan.
   Colors are CSS custom properties so light/dark themes swap automatically.
   Every chart gets a legend (when ≥2 series) and a crosshair tooltip. */
'use strict';

const CHARTS = (() => {

  const NS = 'http://www.w3.org/2000/svg';
  const M = { l: 62, r: 14, t: 14, b: 26 };
  const HEIGHT = 320;

  function el(name, attrs, parent) {
    const node = document.createElementNS(NS, name);
    for (const k in attrs) node.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(node);
    return node;
  }

  function fmtMoney(v) {
    const a = Math.abs(v);
    const sign = v < 0 ? '−£' : '£';
    if (a >= 1e6) return sign + (a / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M';
    if (a >= 1e3) return sign + Math.round(a / 1e3).toLocaleString('en-GB') + 'k';
    return sign + Math.round(a).toLocaleString('en-GB');
  }
  function fmtFull(v) {
    return (v < 0 ? '−£' : '£') + Math.round(Math.abs(v)).toLocaleString('en-GB');
  }

  function niceMax(v) {
    if (v <= 0) return 1;
    const exp = Math.pow(10, Math.floor(Math.log10(v)));
    const f = v / exp;
    const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
    return nice * exp;
  }

  /* Shared frame: svg, scales, gridlines, axes, hover overlay. */
  function frame(container, x, yMax, onHover) {
    container.innerHTML = '';
    container.classList.add('chart-box');
    const w = Math.max(320, container.clientWidth || 640);
    const h = HEIGHT;
    const svg = el('svg', { viewBox: `0 0 ${w} ${h}`, width: '100%', height: h, role: 'img' }, container);
    const plotW = w - M.l - M.r, plotH = h - M.t - M.b;
    const n = x.length;
    const xPos = i => M.l + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const yPos = v => M.t + plotH - (v / yMax) * plotH;

    // y gridlines + labels (hairline, solid, recessive)
    const ticks = 5;
    for (let i = 0; i <= ticks; i++) {
      const v = (yMax / ticks) * i;
      const y = yPos(v);
      el('line', { x1: M.l, x2: w - M.r, y1: y, y2: y, class: i === 0 ? 'axis-line' : 'grid-line' }, svg);
      const t = el('text', { x: M.l - 8, y: y + 4, class: 'tick-label', 'text-anchor': 'end' }, svg);
      t.textContent = fmtMoney(v);
    }
    // x labels
    const step = Math.max(1, Math.ceil(n / 9));
    for (let i = 0; i < n; i += step) {
      const t = el('text', { x: xPos(i), y: h - 8, class: 'tick-label', 'text-anchor': 'middle' }, svg);
      t.textContent = x[i];
    }

    const plot = el('g', {}, svg);

    // crosshair + tooltip
    const cross = el('line', { y1: M.t, y2: M.t + plotH, class: 'crosshair', visibility: 'hidden' }, svg);
    const tip = document.createElement('div');
    tip.className = 'chart-tip';
    tip.hidden = true;
    container.appendChild(tip);

    const overlay = el('rect', { x: M.l, y: M.t, width: plotW, height: plotH, fill: 'transparent' }, svg);
    overlay.style.cursor = 'crosshair';
    overlay.addEventListener('pointermove', ev => {
      const rect = svg.getBoundingClientRect();
      const px = (ev.clientX - rect.left) * (w / rect.width);
      const i = Math.round(((px - M.l) / plotW) * (n - 1));
      const idx = Math.max(0, Math.min(n - 1, i));
      cross.setAttribute('x1', xPos(idx)); cross.setAttribute('x2', xPos(idx));
      cross.setAttribute('visibility', 'visible');
      tip.hidden = false;
      tip.innerHTML = onHover(idx);
      const tipW = tip.offsetWidth;
      let left = (xPos(idx) / w) * rect.width + 14;
      if (left + tipW > rect.width - 8) left = (xPos(idx) / w) * rect.width - tipW - 14;
      tip.style.left = Math.max(4, left) + 'px';
      tip.style.top = '18px';
    });
    overlay.addEventListener('pointerleave', () => {
      cross.setAttribute('visibility', 'hidden');
      tip.hidden = true;
    });

    return { svg, plot, w, h, plotW, plotH, xPos, yPos, overlay };
  }

  function legend(container, items) {
    if (items.length < 2) return;
    const lg = document.createElement('div');
    lg.className = 'chart-legend';
    for (const it of items) {
      const s = document.createElement('span');
      s.className = 'legend-item';
      s.innerHTML = `<span class="legend-swatch" style="background:${it.color}"></span>${it.name}`;
      lg.appendChild(s);
    }
    container.appendChild(lg);
  }

  function tipRows(title, rows) {
    let html = `<div class="tip-title">${title}</div>`;
    for (const r of rows) {
      html += `<div class="tip-row"><span class="tip-key"><span class="legend-swatch" style="background:${r.color}"></span>${r.name}</span><span class="tip-val">${fmtFull(r.value)}</span></div>`;
    }
    return html;
  }

  /* Rounded-top rect path (4px data end, square baseline). */
  function topRoundRect(x, y, w, h, r) {
    r = Math.min(r, w / 2, h);
    return `M${x},${y + h} L${x},${y + r} Q${x},${y} ${x + r},${y} L${x + w - r},${y} Q${x + w},${y} ${x + w},${y + r} L${x + w},${y + h} Z`;
  }

  /* Income stacked bars + spending line. */
  function stackedBars(container, cfg) {
    const { x, series, line, tipTitle } = cfg;
    const n = x.length;
    let maxStack = 0;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (const sr of series) s += sr.values[i] || 0;
      maxStack = Math.max(maxStack, s);
    }
    if (line) maxStack = Math.max(maxStack, ...line.values);
    const yMax = niceMax(maxStack * 1.05);

    const f = frame(container, x, yMax, idx => {
      const rows = series
        .map(sr => ({ name: sr.name, color: sr.color, value: sr.values[idx] || 0 }))
        .filter(r => r.value > 0.5);
      const total = series.reduce((s, sr) => s + (sr.values[idx] || 0), 0);
      rows.push({ name: 'Total income', color: 'var(--ink-muted)', value: total });
      if (line) rows.push({ name: line.name, color: line.color, value: line.values[idx] });
      return tipRows(tipTitle ? tipTitle(idx) : x[idx], rows);
    });

    const slot = f.plotW / n;
    const barW = Math.max(3, Math.min(24, slot - 2));
    const GAP = 2;
    for (let i = 0; i < n; i++) {
      let cum = 0;
      const segs = [];
      for (const sr of series) {
        const v = sr.values[i] || 0;
        if (v > 0) segs.push({ color: sr.color, v0: cum, v1: cum + v });
        cum += v;
      }
      const bx = f.xPos(i) - barW / 2;
      segs.forEach((sg, k) => {
        const yTop = f.yPos(sg.v1);
        let yBot = f.yPos(sg.v0);
        if (k > 0) yBot -= 0; // gap taken from top of lower seg below
        let h = yBot - yTop;
        const isTop = k === segs.length - 1;
        if (!isTop && h > GAP + 1) h -= GAP; // 2px surface gap between segments
        if (h <= 0.4) return;
        if (isTop) {
          el('path', { d: topRoundRect(bx, yTop, barW, h, 4), fill: sg.color }, f.plot);
        } else {
          el('rect', { x: bx, y: yTop, width: barW, height: h, fill: sg.color }, f.plot);
        }
      });
    }

    if (line) {
      const d = line.values.map((v, i) => `${i ? 'L' : 'M'}${f.xPos(i)},${f.yPos(Math.min(v, yMax))}`).join('');
      el('path', { d, class: 'data-line', stroke: line.color }, f.plot);
    }
    f.svg.appendChild(f.overlay); // keep overlay on top
    legend(container, [...series.map(s => ({ name: s.name, color: s.color })),
      ...(line ? [{ name: line.name, color: line.color }] : [])]);
  }

  /* Wealth stacked area + optional standalone lines (e.g. mortgage). */
  function stackedArea(container, cfg) {
    const { x, series, lines = [], tipTitle } = cfg;
    const n = x.length;
    let maxStack = 0;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (const sr of series) s += sr.values[i] || 0;
      maxStack = Math.max(maxStack, s);
    }
    for (const ln of lines) maxStack = Math.max(maxStack, ...ln.values);
    const yMax = niceMax(maxStack * 1.05);

    const f = frame(container, x, yMax, idx => {
      const rows = series
        .map(sr => ({ name: sr.name, color: sr.color, value: sr.values[idx] || 0 }))
        .filter(r => r.value > 0.5);
      const total = series.reduce((s, sr) => s + (sr.values[idx] || 0), 0);
      rows.push({ name: 'Total', color: 'var(--ink-muted)', value: total });
      for (const ln of lines) if (ln.values[idx] > 0.5) rows.push({ name: ln.name, color: ln.color, value: ln.values[idx] });
      return tipRows(tipTitle ? tipTitle(idx) : x[idx], rows);
    });

    const cum = new Array(n).fill(0);
    for (const sr of series) {
      const lower = cum.slice();
      for (let i = 0; i < n; i++) cum[i] += sr.values[i] || 0;
      let d = '';
      for (let i = 0; i < n; i++) d += `${i ? 'L' : 'M'}${f.xPos(i)},${f.yPos(cum[i])}`;
      for (let i = n - 1; i >= 0; i--) d += `L${f.xPos(i)},${f.yPos(lower[i])}`;
      el('path', { d: d + 'Z', fill: sr.color, 'fill-opacity': 0.22, stroke: 'none' }, f.plot);
      let dTop = '';
      for (let i = 0; i < n; i++) dTop += `${i ? 'L' : 'M'}${f.xPos(i)},${f.yPos(cum[i])}`;
      el('path', { d: dTop, class: 'data-line', stroke: sr.color }, f.plot);
    }
    for (const ln of lines) {
      const d = ln.values.map((v, i) => `${i ? 'L' : 'M'}${f.xPos(i)},${f.yPos(Math.min(v, yMax))}`).join('');
      el('path', { d, class: 'data-line', stroke: ln.color }, f.plot);
    }
    f.svg.appendChild(f.overlay);
    legend(container, [...series.map(s => ({ name: s.name, color: s.color })),
      ...lines.map(l => ({ name: l.name, color: l.color }))]);
  }

  /* Monte Carlo percentile fan: 10–90 and 25–75 bands + median. */
  function fan(container, cfg) {
    const { x, bands, tipTitle } = cfg;
    const n = x.length;
    const yMax = niceMax(Math.max(...bands.p90) * 1.05);

    const f = frame(container, x, yMax, idx => tipRows(tipTitle ? tipTitle(idx) : x[idx], [
      { name: '90th percentile', color: 'var(--s1)', value: bands.p90[idx] },
      { name: '75th percentile', color: 'var(--s1)', value: bands.p75[idx] },
      { name: 'Median', color: 'var(--s1)', value: bands.p50[idx] },
      { name: '25th percentile', color: 'var(--s1)', value: bands.p25[idx] },
      { name: '10th percentile', color: 'var(--s1)', value: bands.p10[idx] },
    ]));

    const band = (lo, hi, opacity) => {
      let d = '';
      for (let i = 0; i < n; i++) d += `${i ? 'L' : 'M'}${f.xPos(i)},${f.yPos(Math.min(hi[i], yMax))}`;
      for (let i = n - 1; i >= 0; i--) d += `L${f.xPos(i)},${f.yPos(lo[i])}`;
      el('path', { d: d + 'Z', fill: 'var(--s1)', 'fill-opacity': opacity }, f.plot);
    };
    band(bands.p10, bands.p90, 0.14);
    band(bands.p25, bands.p75, 0.22);
    const d = bands.p50.map((v, i) => `${i ? 'L' : 'M'}${f.xPos(i)},${f.yPos(Math.min(v, yMax))}`).join('');
    el('path', { d, class: 'data-line', stroke: 'var(--s1)' }, f.plot);
    f.svg.appendChild(f.overlay);

    const lg = document.createElement('div');
    lg.className = 'chart-legend';
    lg.innerHTML =
      '<span class="legend-item"><span class="legend-swatch" style="background:var(--s1)"></span>Median</span>' +
      '<span class="legend-item"><span class="legend-swatch" style="background:var(--s1);opacity:.35"></span>25–75%</span>' +
      '<span class="legend-item"><span class="legend-swatch" style="background:var(--s1);opacity:.18"></span>10–90%</span>';
    container.appendChild(lg);
  }

  return { stackedBars, stackedArea, fan, fmtMoney, fmtFull };
})();
