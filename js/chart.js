// Courbe des moyennes journalières en SVG.
import { frDate } from './logic.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (name, attrs, text) => {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
};

export function drawChart(days, thresholds) {
  const W = 360, H = 230, left = 32, right = 8, top = 10, bottom = 24;
  const values = days.flatMap((d) => [d.all.sys, d.all.dia]).concat(thresholds.sys, thresholds.dia);
  const min = Math.floor((Math.min(...values) - 5) / 10) * 10;
  const max = Math.ceil((Math.max(...values) + 5) / 10) * 10;
  const time = (iso) => Date.parse(iso + 'T00:00:00Z');
  const t0 = time(days[0].date);
  const span = time(days.at(-1).date) - t0;
  const x = (iso) => span ? left + ((time(iso) - t0) / span) * (W - left - right) : (left + W - right) / 2;
  const y = (v) => top + ((max - v) / (max - min)) * (H - top - bottom);

  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Courbe de la tension moyenne par jour' });
  const step = max - min > 100 ? 40 : 20;
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) {
    svg.append(el('line', { x1: left, x2: W - right, y1: y(v), y2: y(v), class: 'grid' }));
    svg.append(el('text', { x: left - 4, y: y(v) + 3, 'text-anchor': 'end' }, v));
  }
  for (const key of ['sys', 'dia']) {
    svg.append(el('line', { x1: left, x2: W - right, y1: y(thresholds[key]), y2: y(thresholds[key]), class: `threshold ${key}` }));
    svg.append(el('polyline', { points: days.map((d) => `${x(d.date)},${y(d.all[key])}`).join(' '), class: `line ${key}` }));
    for (const d of days) {
      const dot = el('circle', { cx: x(d.date), cy: y(d.all[key]), r: days.length > 45 ? 1.5 : 3, class: `dot ${key}` });
      dot.append(el('title', {}, `${frDate(d.date)} : ${d.all.sys}/${d.all.dia}`));
      svg.append(dot);
    }
  }
  svg.append(el('text', { x: left, y: H - 6 }, frDate(days[0].date).slice(0, 5)));
  if (days.length > 1) svg.append(el('text', { x: W - right, y: H - 6, 'text-anchor': 'end' }, frDate(days.at(-1).date).slice(0, 5)));
  return svg;
}
