import { NODATA } from '../web/grid.mjs';
import { transferCSV, classificationASCII } from '../web/change.mjs';

const el = (id) => document.getElementById(id);
const canvas = el('changeMap'),
  counts = new Intl.NumberFormat('zh-CN');
const palette = [
  [207, 211, 189],
  [190, 151, 89],
  [58, 135, 130],
  [214, 99, 48],
  [91, 158, 86],
  [137, 105, 153],
];
const missing = [67, 72, 71];
let result,
  worker,
  mode = 'change',
  selected = 0,
  dataset = 'demo',
  raster;
const coord = (i, cols) => [(i % cols) + 1, Math.floor(i / cols) + 1].join(', ');
function status(text, error = false) {
  el('message').textContent = text;
  el('message').classList.toggle('error', error);
}
function basinColor(id) {
  if (id < 0) return missing;
  // Integer hashing gives one consistent colour per terminal cell on both maps.
  const hash = Math.imul(id + 1, 0x9e3779b1) >>> 0;
  return [75 + (hash & 127), 75 + ((hash >>> 8) & 127), 75 + ((hash >>> 16) & 127)];
}
function makeRaster() {
  const { grid, classes, beforeLabels, afterLabels } = result;
  raster = document.createElement('canvas');
  raster.width = grid.cols;
  raster.height = grid.rows;
  const ctx = raster.getContext('2d'),
    image = ctx.createImageData(grid.cols, grid.rows);
  for (let i = 0; i < classes.length; i++) {
    const rgb =
      mode === 'change'
        ? palette[classes[i]] || missing
        : basinColor((mode === 'before' ? beforeLabels : afterLabels)[i]);
    const k = 4 * i;
    image.data[k] = rgb[0];
    image.data[k + 1] = rgb[1];
    image.data[k + 2] = rgb[2];
    image.data[k + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
}
function draw() {
  if (!result) return;
  const { cols, rows } = result.grid;
  const available = Math.max(1, canvas.parentElement.clientWidth - 24);
  const scale = Math.min(available / cols, 350 / rows),
    w = Math.max(1, Math.round(cols * scale)),
    h = Math.max(1, Math.round(rows * scale));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(w * dpr));
  canvas.height = Math.max(1, Math.round(h * dpr));
  canvas.style.width = w + 'px';
  canvas.style.height = h + 'px';
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(raster, 0, 0, canvas.width, canvas.height);
  const dx = canvas.width / cols,
    dy = canvas.height / rows,
    x = ((selected % cols) + 0.5) * dx,
    y = (Math.floor(selected / cols) + 0.5) * dy;
  const r = Math.max(3 * dpr, Math.min(dx, dy) * 0.28);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.strokeStyle = '#24251e';
  ctx.lineWidth = 4 * dpr;
  ctx.stroke();
  ctx.strokeStyle = '#fffbea';
  ctx.lineWidth = 1.5 * dpr;
  ctx.stroke();
}
function selection() {
  const { grid, beforeElevation, afterElevation, beforeLabels, afterLabels } = result;
  el('where').textContent = '列、行 ' + coord(selected, grid.cols);
  for (const [id, label, z, basin] of [
    ['then', '旧地形', beforeElevation, beforeLabels],
    ['now', '新地形', afterElevation, afterLabels],
  ]) {
    el(id).textContent =
      label +
      ' · ' +
      (z[selected] === NODATA
        ? '无数据'
        : z[selected] / 100 + ' m → 出口 ' + coord(basin[selected], grid.cols));
  }
  draw();
}
function show() {
  const { summary: s, routes, grid } = result;
  el('moved').textContent = counts.format(s.changedOutlet);
  el('stats').textContent =
    '共同覆盖 ' +
    counts.format(s.paired) +
    ' 格，直接下游改变 ' +
    counts.format(s.changedReceiver) +
    ' 格。地面抬高 ' +
    counts.format(s.raised) +
    ' 格、降低 ' +
    counts.format(s.lowered) +
    ' 格。新增有效格 ' +
    s.gained +
    '，失去有效格 ' +
    s.lost +
    '。';
  el('transfers').replaceChildren();
  for (const r of routes.slice(0, 20)) {
    const tr = document.createElement('tr');
    for (const value of [coord(r.from, grid.cols), coord(r.to, grid.cols), counts.format(r.cells)]) {
      const td = document.createElement('td');
      td.textContent = value;
      tr.append(td);
    }
    el('transfers').append(tr);
  }
  el('more').textContent =
    routes.length > 20
      ? '表中列出按格数排序的前 20 组；CSV 含全部 ' + routes.length + ' 组。'
      : routes.length
        ? ''
        : '没有共同有效格更换出口。';
  setLayer(mode);
}
function setLayer(next) {
  mode = next;
  for (const b of el('layers').querySelectorAll('button'))
    b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
  el('legend').textContent =
    mode === 'change'
      ? '橙：换出口　蓝绿：换直接下游　土黄：高程或填深改变　淡灰绿：稳定　绿：新覆盖　紫：失去覆盖　深灰：两期缺失'
      : '同一颜色代表同一终点格，两张图使用相同的出口配色。';
  if (result) {
    makeRaster();
    selection();
  }
}
function compute(payload, which) {
  worker?.terminate();
  worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  const current = worker;
  status('正在比较两次地形…');
  el('saveCSV').disabled = el('saveASC').disabled = true;
  function finish() {
    current.terminate();
    if (worker === current) worker = null;
    el('saveCSV').disabled = el('saveASC').disabled = !result;
  }
  current.onerror = (e) => {
    if (worker !== current) return;
    status('计算失败：' + e.message, true);
    finish();
  };
  current.onmessage = ({ data }) => {
    if (worker !== current) return;
    if (!data.ok) {
      status('比较失败：' + data.error, true);
      finish();
      return;
    }
    if (
      which !== dataset ||
      !result ||
      data.grid.cols !== result.grid.cols ||
      data.grid.rows !== result.grid.rows
    ) {
      selected = Math.floor(data.grid.rows / 2) * data.grid.cols + Math.floor(data.grid.cols / 2);
    }
    dataset = which;
    result = data;
    show();
    status(
      which === 'demo'
        ? '双出口示例已计算。'
        : '已比较 ' + payload.before.name + ' 与 ' + payload.after.name + '。'
    );
    finish();
  };
  current.postMessage(payload);
}
function demo() {
  el('value').textContent = el('gate').value + ' 米';
  compute({ gate: Number(el('gate').value) }, 'demo');
}
el('gate').oninput = demo;
el('example').onclick = () => {
  el('gate').value = '8';
  demo();
};
el('compare').onclick = () => {
  const before = el('oldFile').files[0],
    after = el('newFile').files[0];
  if (!before || !after) {
    status('请分别选择旧地形和新地形。', true);
    return;
  }
  compute({ before, after }, 'files');
};
for (const b of el('layers').querySelectorAll('button')) b.onclick = () => setLayer(b.dataset.mode);
canvas.onclick = (e) => {
  if (!result) return;
  const box = canvas.getBoundingClientRect(),
    { cols, rows } = result.grid;
  const c = Math.max(0, Math.min(cols - 1, Math.floor(((e.clientX - box.left) / box.width) * cols)));
  const r = Math.max(0, Math.min(rows - 1, Math.floor(((e.clientY - box.top) / box.height) * rows)));
  selected = r * cols + c;
  selection();
};
canvas.onkeydown = (e) => {
  if (!result) return;
  const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!delta) return;
  e.preventDefault();
  const { cols, rows } = result.grid,
    c = selected % cols,
    r = Math.floor(selected / cols);
  selected =
    Math.max(0, Math.min(rows - 1, r + delta[1])) * cols + Math.max(0, Math.min(cols - 1, c + delta[0]));
  selection();
};
function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
el('saveCSV').onclick = () => {
  if (result) download('outlet-transfers.csv', transferCSV(result.routes, result.grid.cols), 'text/csv');
};
el('saveASC').onclick = () => {
  if (result)
    download('drainage-changes.asc', classificationASCII(result.grid, result.classes), 'text/plain');
};
new ResizeObserver(draw).observe(canvas.parentElement);
demo();
