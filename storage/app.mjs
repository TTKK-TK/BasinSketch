import { NODATA } from '../web/grid.mjs';
import {
  depressionInfo,
  storageCurve,
  stageAt,
  metresToStageCm,
  spillPath,
  inventoryCSV,
  curveCSV,
} from '../web/storage.mjs';

const el = (id) => document.getElementById(id);
const fmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const number = (x) => (x !== 0 && Math.abs(x) < 0.01 ? x.toExponential(2) : fmt.format(x));
let data, selected, curve, path, stage, sourceWorker, raster, view, routeOverlay;
let points = [],
  areaPoints = [],
  plotMode = 'storage';
let metreGrid = true,
  sourceName = 'demo';
const volumeUnit = () => (metreGrid ? 'm³' : 'm·水平坐标单位²'),
  areaUnit = () => (metreGrid ? 'm²' : '水平坐标单位²');
function notice(message, error = false) {
  el('status').textContent = message;
  el('status').classList.toggle('error', error);
}

function prepareRaster(g) {
  const scale = Math.min(1, 800 / g.cols, 650 / g.rows),
    w = Math.max(1, Math.round(g.cols * scale)),
    h = Math.max(1, Math.round(g.rows * scale));
  const surface = document.createElement('canvas');
  surface.width = w;
  surface.height = h;
  const ctx = surface.getContext('2d'),
    base = ctx.createImageData(w, h),
    cells = new Int32Array(w * h);
  let low = Infinity,
    high = -Infinity;
  for (const z of g.elevation)
    if (z !== NODATA) {
      low = Math.min(low, z);
      high = Math.max(high, z);
    }
  const span = Math.max(1, high - low);
  for (let py = 0, j = 0; py < h; py++)
    for (let px = 0; px < w; px++, j++) {
      const x = Math.min(g.cols - 1, Math.floor(((px + 0.5) * g.cols) / w)),
        y = Math.min(g.rows - 1, Math.floor(((py + 0.5) * g.rows) / h));
      const i = y * g.cols + x,
        z = g.elevation[i],
        p = j * 4;
      cells[j] = i;
      let color;
      if (z === NODATA) color = [215, 217, 206];
      else {
        const e = g.elevation[y * g.cols + Math.min(g.cols - 1, x + 1)],
          s = g.elevation[Math.min(g.rows - 1, y + 1) * g.cols + x];
        const hill = Math.max(
          -30,
          Math.min(30, (((e === NODATA ? z : e) - z + (s === NODATA ? z : s) - z) * 400) / span),
        );
        const t = (z - low) / span,
          contour = Math.floor(t * 22) !== Math.floor((e === NODATA ? t : (e - low) / span) * 22) ? -10 : 0;
        color = [
          112 + 116 * t + hill + contour,
          139 + 83 * t + hill + contour,
          113 + 70 * t + hill + contour,
        ];
      }
      for (let k = 0; k < 3; k++) base.data[p + k] = color[k];
      base.data[p + 3] = 255;
    }
  return { surface, ctx, base, cells, pixels: ctx.createImageData(w, h) };
}

function sizeCanvas(c) {
  const r = c.getBoundingClientRect(),
    dpr = Math.min(2, window.devicePixelRatio || 1),
    w = Math.max(1, Math.round(r.width * dpr)),
    h = Math.max(1, Math.round(r.height * dpr));
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: r.width, h: r.height };
}

function paintMap() {
  if (!data || !raster) return;
  const { book, grid } = data,
    { base, surface, pixels, cells } = raster;
  pixels.data.set(base.data);
  for (let j = 0; j < cells.length; j++) {
    const cell = cells[j],
      id = book.marks[cell];
    if (!id) continue;
    const p = 4 * j,
      active = selected?.id === id;
    let red = active ? 231 : 121,
      green = active ? 170 : 163,
      blue = active ? 91 : 151;
    if (active && grid.elevation[cell] < stage) {
      const t = Math.min(1, (stage - grid.elevation[cell]) / Math.max(1, selected.maxDepthCm));
      red = 61 - 36 * t;
      green = 143 - 50 * t;
      blue = 148 - 46 * t;
    }
    pixels.data[p] = red;
    pixels.data[p + 1] = green;
    pixels.data[p + 2] = blue;
  }
  raster.ctx.putImageData(pixels, 0, 0);
  const { ctx, w, h } = sizeCanvas(el('map')),
    scale = Math.min(w / grid.cols, h / grid.rows),
    mw = grid.cols * scale,
    mh = grid.rows * scale;
  const x0 = (w - mw) / 2,
    y0 = (h - mh) / 2;
  view = { x0, y0, scale, mw, mh };
  ctx.fillStyle = '#d3daca';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(surface, x0, y0, mw, mh);
  if (!selected) return;
  const c = el('map');
  if (!routeOverlay || routeOverlay.width !== c.width || routeOverlay.height !== c.height) {
    routeOverlay = document.createElement('canvas');
    routeOverlay.width = c.width;
    routeOverlay.height = c.height;
    const routeCtx = routeOverlay.getContext('2d');
    routeCtx.scale(c.width / w, c.height / h);
    const xy = (i) => [x0 + ((i % grid.cols) + 0.5) * scale, y0 + (Math.floor(i / grid.cols) + 0.5) * scale];
    routeCtx.beginPath();
    for (let j = 0; j < path.length; j++) {
      const [x, y] = xy(path[j]);
      if (j === 0) routeCtx.moveTo(x, y);
      else routeCtx.lineTo(x, y);
    }
    routeCtx.lineWidth = 2;
    routeCtx.strokeStyle = '#f5eac2';
    routeCtx.stroke();
    const [sx, sy] = xy(selected.spillCell);
    routeCtx.translate(sx, sy);
    routeCtx.rotate(Math.PI / 4);
    routeCtx.fillStyle = '#fff6cb';
    routeCtx.strokeStyle = '#4d432c';
    routeCtx.fillRect(-4, -4, 8, 8);
    routeCtx.strokeRect(-4, -4, 8, 8);
  }
  ctx.drawImage(routeOverlay, 0, 0, w, h);
}

function paintCurve() {
  const { ctx, w, h } = sizeCanvas(el('curve'));
  ctx.clearRect(0, 0, w, h);
  if (!curve || w < 20 || h < 20) return;
  const areaMode = plotMode === 'area',
    series = areaMode ? areaPoints : points;
  const limit = areaMode ? selected.area : selected.capacity;
  const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 });
  ctx.font = '11px system-ui';
  const x0 = Math.max(35, ctx.measureText(compact.format(limit)).width + 12),
    x1 = w - 17,
    y0 = h - 23,
    y1 = 21;
  const point = (f, v) => [x0 + f * (x1 - x0), y0 - v * (y0 - y1)];
  ctx.strokeStyle = '#d7dcd1';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#50655a';
  ctx.textAlign = 'right';
  for (const v of [0, 0.5, 1]) {
    const y = point(0, v)[1];
    ctx.fillText(compact.format(limit * v), x0 - 5, y + 3);
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
    ctx.stroke();
  }
  ctx.textAlign = 'left';
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  for (const [f, v] of series) ctx.lineTo(...point(f, v));
  ctx.lineTo(x1, y0);
  ctx.closePath();
  ctx.fillStyle = '#cfded0';
  ctx.fill();
  ctx.beginPath();
  for (const [f, v] of series) ctx.lineTo(...point(f, v));
  ctx.strokeStyle = '#347469';
  ctx.lineWidth = 2;
  ctx.stroke();
  const s = stageAt(curve, stage),
    [x, y] = point(
      (stage - selected.floorCm) / selected.maxDepthCm,
      areaMode ? s.wetCells / selected.cells : s.fraction,
    );
  ctx.strokeStyle = '#ab783b';
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(x, y0);
  ctx.lineTo(x, y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(x, y, 4, 0, Math.PI * 2);
  ctx.fillStyle = '#a46123';
  ctx.fill();
  ctx.fillStyle = '#50655a';
  ctx.fillText(areaMode ? areaUnit() : volumeUnit(), x0, 12);
  ctx.fillText(number(selected.floorCm / 100) + ' m', x0, h - 5);
  ctx.textAlign = 'right';
  ctx.fillText(number(selected.spillCm / 100) + ' m', x1, h - 5);
  ctx.textAlign = 'left';
}

function updateStage(value) {
  if (!curve) return;
  stage = value;
  const s = stageAt(curve, stage);
  el('stage').value = String(stage);
  el('stage').setAttribute('aria-valuetext', number(stage / 100) + ' 米');
  el('metres').value = String(Math.round(stage) / 100);
  el('volume').textContent = number(s.storage) + ' ' + volumeUnit();
  el('share').textContent = '占满蓄容量 ' + number(s.fraction * 100) + '%';
  el('area').textContent = number(s.wetArea) + ' ' + areaUnit() + ' · ' + number(s.wetCells) + ' 格';
  paintMap();
  paintCurve();
}

function choose(id) {
  const { book, grid, receiver } = data;
  selected = depressionInfo(book, id);
  curve = storageCurve(grid, book, id);
  path = spillPath(book, receiver, id);
  routeOverlay = null;
  if (![...el('bowls').options].some((o) => Number(o.value) === id)) {
    const previous = el('bowls').querySelector('[data-extra]');
    previous?.remove();
    const option = new Option('洼地 ' + id, String(id));
    option.dataset.extra = 'true';
    el('bowls').add(option);
  }
  el('bowls').value = String(id);
  el('number').value = String(id);
  el('chosen').textContent = '编号 ' + id;
  el('stage').min = String(selected.floorCm);
  el('stage').max = String(selected.spillCm);
  el('metres').min = String(selected.floorCm / 100);
  el('metres').max = String(selected.spillCm / 100);
  el('floor').textContent = '盆底 ' + number(selected.floorCm / 100) + ' m';
  el('spill').textContent = '溢流 ' + number(selected.spillCm / 100) + ' m';
  el('depth').textContent = number(selected.maxDepthCm / 100) + ' m';
  el('exits').textContent = selected.rimContacts + ' / ' + selected.routedExits;
  const cell = (i) => '第 ' + (Math.floor(i / grid.cols) + 1) + ' 行、第 ' + ((i % grid.cols) + 1) + ' 列';
  el('routeNote').textContent =
    '代表路径从' +
    cell(selected.floorCell) +
    '的最低格出发，在' +
    cell(selected.spillCell) +
    '首次到达干边缘。';
  points = [];
  areaPoints = [];
  const exact = curve.levels.length <= 440;
  const stages = exact
    ? curve.levels
    : Array.from({ length: 441 }, (_, j) => selected.floorCm + (selected.maxDepthCm * j) / 440);
  for (const [i, z] of stages.entries()) {
    const f = (z - selected.floorCm) / selected.maxDepthCm,
      s = stageAt(curve, z);
    points.push([f, s.fraction]);
    areaPoints.push([f, s.wetCells / selected.cells]);
    if (exact && i + 1 < stages.length) areaPoints.push([f, curve.rightWet[i] / selected.cells]);
  }
  updateStage(selected.spillCm);
}

function mount(payload, isDemo, name) {
  data = payload;
  metreGrid = isDemo || Boolean(payload.grid.geoTIFF?.epsg);
  sourceName = name;
  const { book, grid, top } = data;
  selected = null;
  curve = null;
  path = null;
  raster = prepareRaster(grid);
  el('dimensions').textContent = grid.cols + ' × ' + grid.rows + ' 格';
  el('count').textContent = number(book.count) + ' 处';
  el('total').textContent = number(book.capacity) + ' ' + volumeUnit();
  el('bowls').replaceChildren(
    ...top.map(
      (id) =>
        new Option(
          '洼地 ' + id + ' · ' + number(book.offsets[id] - book.offsets[id - 1]) + ' 格',
          String(id),
        ),
    ),
  );
  el('number').max = String(book.count);
  el('find').hidden = top.length === book.count;
  for (const k of ['bowls', 'stage', 'metres', 'saveCurve']) el(k).disabled = !book.count;
  el('saveList').disabled = false;
  if (book.count) choose(top[0]);
  else {
    el('bowls').add(new Option('没有洼地', ''));
    for (const k of ['volume', 'share', 'chosen', 'floor', 'spill', 'area', 'depth', 'exits'])
      el(k).textContent = '—';
    el('metres').value = '';
    el('routeNote').textContent = '这个栅格没有需要填高的格子。';
    paintMap();
    paintCurve();
  }
  notice((isDemo ? '示例河谷' : name) + ' · ' + number(book.wetCount) + ' 个正填深格。');
}
function load(file = null) {
  sourceWorker?.terminate();
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  sourceWorker = worker;
  notice('正在识别洼地…');
  const finish = () => {
    worker.terminate();
    if (sourceWorker === worker) sourceWorker = null;
  };
  worker.onmessage = ({ data: out }) => {
    if (sourceWorker !== worker) return;
    finish();
    if (out.error) notice(out.error, true);
    else mount(out, !file, file?.name || 'demo');
  };
  worker.onerror = () => {
    if (sourceWorker === worker) {
      finish();
      notice('无法计算栅格，请检查文件后重新载入。', true);
    }
  };
  worker.postMessage({ file });
}
function save(name, chunks) {
  const b = new Blob([...chunks], { type: 'text/csv;charset=utf-8' }),
    u = URL.createObjectURL(b),
    a = document.createElement('a');
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 1000);
}
const fileBase = () =>
  sourceName
    .replace(/\.[^.]+$/u, '')
    .replace(/[\\/:*?"<>|]/gu, '_')
    .slice(0, 100);
el('upload').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (file) load(file);
  e.target.value = '';
});
el('demo').addEventListener('click', () => load());
el('bowls').addEventListener('change', (e) => choose(Number(e.target.value)));
el('find').addEventListener('submit', (e) => {
  e.preventDefault();
  const id = Number(el('number').value);
  if (id >= 1 && id <= data.book.count && Number.isInteger(id)) choose(id);
});
el('stage').addEventListener('input', (e) => updateStage(Number(e.target.value)));
el('metres').addEventListener('change', (e) => {
  if (e.target.value !== '' && e.target.reportValidity())
    updateStage(metresToStageCm(Number(e.target.value)));
  else e.target.value = String(stage / 100);
});
el('map').addEventListener('click', (e) => {
  if (!data || !view) return;
  const rect = el('map').getBoundingClientRect();
  const col = Math.floor((e.clientX - rect.left - view.x0) / view.scale),
    row = Math.floor((e.clientY - rect.top - view.y0) / view.scale);
  if (col < 0 || col >= data.grid.cols || row < 0 || row >= data.grid.rows) return;
  const id = data.book.marks[row * data.grid.cols + col];
  if (id) choose(id);
  else notice('所选格的填深为零或没有高程。');
});
el('saveList').addEventListener('click', () =>
  save(fileBase() + '-depressions.csv', inventoryCSV(data.grid, data.book)),
);
el('saveCurve').addEventListener('click', () =>
  save(fileBase() + '-storage-' + selected.id + '.csv', curveCSV(curve)),
);
document.querySelectorAll('[data-plot]').forEach((btn) =>
  btn.addEventListener('click', () => {
    plotMode = btn.dataset.plot;
    document
      .querySelectorAll('[data-plot]')
      .forEach((item) => item.setAttribute('aria-pressed', String(item === btn)));
    el('curve').setAttribute('aria-label', plotMode === 'area' ? '水位与淹没面积曲线' : '水位与蓄水量曲线');
    paintCurve();
  }),
);
new ResizeObserver(() => {
  paintMap();
  paintCurve();
}).observe(document.querySelector('.workbench'));
load();
