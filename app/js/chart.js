// Small dependency-free SVG charts with hover crosshair + tooltip.
(function (WAS) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';

  function el(name, attrs, parent) {
    const e = document.createElementNS(NS, name);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }

  // Ticks on a "nice" step, rounded outward so the data always fits.
  function niceTicks(min, max, count) {
    if (min === max) { max = min + 1; }
    const span = max - min;
    const step0 = Math.pow(10, Math.floor(Math.log10(span / count)));
    const err = span / count / step0;
    const step = step0 * (err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1);
    const ticks = [];
    const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
    for (let v = lo; v <= hi + step * 1e-6; v += step) ticks.push(v);
    return ticks;
  }

  // points: [{x: day, y: value}] ; opts: {title, kind: 'line'|'bar', color, fmt(y) -> html, fmtAxis(y) -> text, xMin, xMax,
  //   refLine: {y, label} dashed reference line, marks: [{x, y, tip}] extra dots (e.g. sales)}
  function render(container, points, opts) {
    container.innerHTML = '';
    container.classList.add('chart');
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = opts.title;
    container.appendChild(title);
    if (!points.length) {
      const p = document.createElement('div');
      p.className = 'muted small';
      p.textContent = 'No data in this period.';
      container.appendChild(p);
      return;
    }
    const W = Math.max(280, container.clientWidth || 560), H = opts.height || 150;
    const m = { l: 54, r: 10, t: 8, b: 22 };
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': opts.title });
    container.appendChild(svg);

    const xMin = opts.xMin ?? Math.min(...points.map((p) => p.x));
    const xMax = opts.xMax ?? Math.max(...points.map((p) => p.x));
    const ys = points.map((p) => p.y)
      .concat(opts.refLine ? [opts.refLine.y] : [])
      .concat((opts.marks || []).map((p) => p.y));
    const yMin = opts.kind === 'bar' ? 0 : Math.min(...ys) * 0.95;
    const ticks = niceTicks(yMin, Math.max(...ys), 4);
    const y0 = opts.kind === 'bar' ? 0 : ticks[0], y1 = ticks[ticks.length - 1];
    const slot = (W - m.l - m.r) / Math.max(1, xMax - xMin + 1);
    const X = (x) => m.l + (x - xMin + 0.5) * slot;
    const Y = (y) => m.t + (H - m.t - m.b) * (1 - (y - y0) / ((y1 - y0) || 1));

    const grid = el('g', { class: 'grid' }, svg);
    const axis = el('g', { class: 'axis' }, svg);
    for (const t of ticks) {
      el('line', { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t) }, grid);
      el('text', { x: m.l - 6, y: Y(t) + 3, 'text-anchor': 'end' }, axis).textContent = opts.fmtAxis(t);
    }
    el('line', { class: 'baseline', x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b }, svg);
    const labelEvery = Math.ceil((xMax - xMin + 1) / 6);
    for (let x = xMax; x >= xMin; x -= labelEvery) {
      const d = WAS.dayToDate(x);
      el('text', { x: X(x), y: H - 6, 'text-anchor': 'middle' }, axis).textContent = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }

    if (opts.kind === 'bar') {
      const bw = Math.max(2, Math.min(18, slot - 2));
      for (const p of points) {
        const top = Y(p.y), h = Math.max(1, H - m.b - top);
        const r = Math.min(4, bw / 2, h);
        // rounded data end at the top, square at the baseline
        el('path', {
          fill: opts.color,
          d: `M${X(p.x) - bw / 2},${H - m.b} V${top + r} Q${X(p.x) - bw / 2},${top} ${X(p.x) - bw / 2 + r},${top} H${X(p.x) + bw / 2 - r} Q${X(p.x) + bw / 2},${top} ${X(p.x) + bw / 2},${top + r} V${H - m.b} Z`,
        }, svg);
      }
    } else {
      // break the line where scan days are missing
      let d = '';
      points.forEach((p, i) => {
        const joined = i > 0 && p.x - points[i - 1].x === 1;
        d += (joined ? 'L' : 'M') + X(p.x) + ',' + Y(p.y);
      });
      el('path', { d, fill: 'none', stroke: opts.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
      for (const p of points) {
        const prev = points.find((q) => q.x === p.x - 1), next = points.find((q) => q.x === p.x + 1);
        if (!prev && !next) el('circle', { cx: X(p.x), cy: Y(p.y), r: 3, fill: opts.color }, svg);
      }
    }

    if (opts.refLine) {
      el('line', { class: 'refline', x1: m.l, x2: W - m.r, y1: Y(opts.refLine.y), y2: Y(opts.refLine.y) }, svg);
      if (opts.refLine.label) el('text', { class: 'reflabel', x: W - m.r - 2, y: Y(opts.refLine.y) - 4, 'text-anchor': 'end' }, svg).textContent = opts.refLine.label;
    }
    for (const p of opts.marks || []) {
      const c = el('circle', { class: 'mark', cx: X(p.x), cy: Y(p.y), r: 4 }, svg);
      if (p.tip) el('title', {}, c).textContent = p.tip;
    }

    // hover layer
    const cross = el('line', { class: 'crosshair', y1: m.t, y2: H - m.b, visibility: 'hidden' }, svg);
    const dot = el('circle', { r: 5, fill: opts.color, stroke: '#191919', 'stroke-width': 2, visibility: 'hidden' }, svg);
    const hit = el('rect', { x: m.l, y: 0, width: W - m.l - m.r, height: H, fill: 'transparent' }, svg);
    const tip = document.getElementById('tooltip');
    hit.addEventListener('mousemove', (ev) => {
      const box = svg.getBoundingClientRect();
      const px = (ev.clientX - box.left) * (W / box.width);
      let best = points[0];
      for (const p of points) if (Math.abs(X(p.x) - px) < Math.abs(X(best.x) - px)) best = p;
      cross.setAttribute('x1', X(best.x)); cross.setAttribute('x2', X(best.x)); cross.setAttribute('visibility', 'visible');
      if (opts.kind !== 'bar') { dot.setAttribute('cx', X(best.x)); dot.setAttribute('cy', Y(best.y)); dot.setAttribute('visibility', 'visible'); }
      const sold = (opts.marks || []).filter((p) => p.x === best.x && p.tip).map((p) => `<div style="color:var(--good)">● ${p.tip}</div>`).join('');
      tip.innerHTML = `<div class="muted">${WAS.dayToDate(best.x).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</div>${opts.fmt(best)}${sold}`;
      tip.hidden = false;
      tip.style.left = Math.min(window.innerWidth - tip.offsetWidth - 8, ev.clientX + 14) + 'px';
      tip.style.top = (ev.clientY - 10) + 'px';
    });
    hit.addEventListener('mouseleave', () => {
      cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true;
    });
  }

  WAS.chart = { render };
})(globalThis.WAS = globalThis.WAS || {});
