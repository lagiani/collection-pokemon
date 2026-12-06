// Courbe d'une seule série (valeur en euros dans le temps), avec repère et
// info-bulle au survol ou au toucher. Pas de légende : le titre nomme la série.

const W = 640, H = 220, M = { t: 12, r: 12, b: 26, l: 52 };
const fmtEur = (n) => n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: n >= 1000 ? 0 : 2 });
const fmtDate = (d) => new Date(d + 'T00:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const fmtDateLong = (d) => new Date(d + 'T00:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

function niceTicks(min, max, count = 4) {
  if (min === max) { min = min * 0.9; max = max * 1.1 || 1; }
  const raw = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}

// points : [{ d: 'AAAA-MM-JJ', v: nombre }] triés par date
export function lineChart(container, points, { label = 'Valeur' } = {}) {
  container.innerHTML = '';
  if (!points.length) {
    container.innerHTML = '<p class="muted small">Pas encore d\'historique : il se construit au fil des relevés.</p>';
    return;
  }
  if (new Set(points.map((p) => p.d)).size < 2) {
    container.innerHTML = `<p class="muted small">Une seule valeur pour l'instant (${fmtEur(points[points.length - 1].v)}) : la courbe apparaîtra dès qu'une deuxième valeur sera enregistrée.</p>`;
    return;
  }

  const t0 = Date.parse(points[0].d), t1 = Date.parse(points[points.length - 1].d) || t0 + 1;
  const span = t1 - t0 || 1;
  const vals = points.map((p) => p.v);
  const ticks = niceTicks(Math.min(...vals), Math.max(...vals));
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const x = (d) => M.l + ((Date.parse(d) - t0) / span) * (W - M.l - M.r);
  const y = (v) => H - M.b - ((v - y0) / (y1 - y0 || 1)) * (H - M.t - M.b);

  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.d).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const area = `${path}L${x(points[points.length - 1].d).toFixed(1)},${H - M.b}L${x(points[0].d).toFixed(1)},${H - M.b}Z`;
  const mid = new Date((t0 + t1) / 2).toISOString().slice(0, 10);
  const xTicks = span >= 4 * 864e5 ? [points[0].d, mid, points[points.length - 1].d] : [points[0].d, null, points[points.length - 1].d];

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label} : de ${fmtEur(points[0].v)} à ${fmtEur(points[points.length - 1].v)}">
      <g class="grid">${ticks.map((t) => `<line x1="${M.l}" x2="${W - M.r}" y1="${y(t)}" y2="${y(t)}"/>`).join('')}</g>
      <g class="axis">
        ${ticks.map((t) => `<text x="${M.l - 6}" y="${y(t) + 4}" text-anchor="end">${fmtEur(t)}</text>`).join('')}
        ${xTicks.map((d, i) => d ? `<text x="${x(d)}" y="${H - 6}" text-anchor="${['start', 'middle', 'end'][i]}">${fmtDate(d)}</text>` : '').join('')}
      </g>
      <path class="area" d="${area}"/>
      <path class="series" d="${path}"/>
      <line class="cross" y1="${M.t}" y2="${H - M.b}" visibility="hidden"/>
      <circle class="dot" r="5" visibility="hidden"/>
      <rect x="${M.l}" y="0" width="${W - M.l - M.r}" height="${H}" fill="transparent" class="hit"/>
    </svg>
    <div class="tip" hidden></div>`;

  const svg = container.querySelector('svg');
  const cross = svg.querySelector('.cross'), dot = svg.querySelector('.dot');
  const tip = container.querySelector('.tip');
  const hide = () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  const show = (clientX) => {
    const r = svg.getBoundingClientRect();
    const sx = ((clientX - r.left) / r.width) * W;
    let best = points[0];
    for (const p of points) if (Math.abs(x(p.d) - sx) < Math.abs(x(best.d) - sx)) best = p;
    const px = x(best.d), py = y(best.v);
    cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.textContent = `${fmtDateLong(best.d)} · ${fmtEur(best.v)}`;
    const left = Math.min(Math.max((px / W) * r.width, 70), r.width - 70);
    tip.style.left = `${left}px`;
  };
  svg.addEventListener('pointermove', (e) => show(e.clientX));
  svg.addEventListener('pointerdown', (e) => show(e.clientX));
  svg.addEventListener('pointerleave', hide);
}
