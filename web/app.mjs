import { makeTerrain, writeASCII, NODATA } from './grid.mjs';
import {writeGeoTIFF} from './geotiff.mjs';
import { TerrainEditor } from './edit.mjs';
import { cellCenter, integerASCII } from './export.mjs';
import { mountMap } from './map.mjs';
import { makeMesh, drawRelief } from './relief.mjs';
import {
  extractNetwork,
  networkCSVChunks,
  networkWKTChunks,
  longitudinalProfile,
  profileDisplayIndices,
  profileCSVChunks,
} from './network.mjs';

const el = (id) => document.getElementById(id);
const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const metre = (cm) => numbers.format(cm / 100) + ' m';
const state = {
  grid: null,
  a: null,
  editor: null,
  selected: -1,
  mode: 'elevation',
  tool: 'inspect',
  revision: 0,
  name: 'demo',
  id: 0,
  inFlight: false,
  pending: null,
  sourceLoading: false,
  mesh: null,
  profile: null,
  network: null,
  networkThreshold: null,
};
let worker = null;
function status(text, error = false) {
  el('status').textContent = text;
  el('status').classList.toggle('error', error);
}
function valid(index) {
  return (
    state.grid &&
    Number.isInteger(index) &&
    index >= 0 &&
    index < state.grid.elevation.length &&
    state.grid.elevation[index] !== NODATA
  );
}
function threshold() {
  const input = el('streamMin');
  return input.checkValidity() && input.value !== '' ? Number(input.value) : 40;
}
function updateMap() {
  if (!state.grid) return;
  const is3d = state.mode === 'relief';
  el('map').hidden = is3d;
  el('relief').hidden = !is3d;
  el('mapFoot').hidden = is3d;
  el('reliefFoot').hidden = !is3d;
  if (is3d) {
    state.mesh ??= makeMesh(state.grid);
    drawRelief(el('relief'), state.mesh, {
      angle: Number(el('angle').value),
      exaggeration: Number(el('exaggeration').value),
    });
  } else {
    map.setData(state.grid, state.a, {
      mode: state.mode,
      selected: state.selected,
      streams: el('streams').checked,
      streamMin: threshold(),
      tool: state.tool,
      radius: Number(el('radius').value),
      revision: state.revision,
    });
  }
}
function profilePlot() {
  const canvas = el('profile'),
    box = canvas.getBoundingClientRect(),
    w = box.width,
    h = box.height;
  if (!w || !h) return;
  const pixel = Math.min(2, devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * pixel) || canvas.height !== Math.round(h * pixel)) {
    canvas.width = Math.round(w * pixel);
    canvas.height = Math.round(h * pixel);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(pixel, 0, 0, pixel, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const p = state.profile;
  if (!p?.indices.length) return;
  let low = Infinity,
    high = -Infinity;
  for (let i = 0; i < p.indices.length; i++) {
    low = Math.min(low, p.elevationCM[i]);
    high = Math.max(high, p.filledCM[i]);
  }
  const left = 59,
    right = Math.max(left + 1, w - 12),
    top = 12,
    bottom = h - 20,
    span = Math.max(1, high - low);
  ctx.font = '10px Consolas,monospace';
  ctx.fillStyle = '#607267';
  ctx.strokeStyle = '#d6dacc';
  for (const f of [0, 0.5, 1]) {
    const y = bottom - f * (bottom - top);
    ctx.fillText(numbers.format((low + span * f) / 100) + ' m', 1, y + 3);
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }
  const keep = profileDisplayIndices(p, Math.max(12, Math.floor(w)));
  for (const [values, color, dash] of [
    [p.elevationCM, '#855c38', []],
    [p.filledCM, '#216a73', [5, 3]],
  ]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash(dash);
    ctx.beginPath();
    for (const [k, i] of keep.entries()) {
      const x = left + (p.distance[i] / Math.max(p.length, 1)) * (right - left),
        y = bottom - ((values[i] - low) / span) * (bottom - top);
      if (k === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.fillStyle = '#607267';
  ctx.fillText('0', left, h - 3);
  const end = numbers.format(p.length);
  ctx.fillText(end, right - ctx.measureText(end).width, h - 3);
}
function inspect() {
  const a = state.a,
    grid = state.grid,
    i = state.selected;
  const c =
    grid && Number.isInteger(i) && i >= 0 && i < grid.elevation.length ? cellCenter(grid, i) : null;
  el('coords').textContent = c ? [c.col + 1, c.row + 1].join(', ') : '—';
  if (!a || !valid(i)) {
    for (const id of ['height', 'filled', 'depth', 'upstream', 'outlet']) el(id).textContent = '—';
    state.profile = null;
    el('pathInfo').textContent = c ? '所选像元无高程数据。' : '请选择一个有高程的像元。';
    el('pathCsv').disabled = true;
    profilePlot();
    return;
  }
  const o = cellCenter(grid, a.labels[i]);
  el('height').textContent = metre(grid.elevation[i]);
  el('filled').textContent = metre(a.filled[i]);
  el('depth').textContent = metre(a.depth[i]);
  el('upstream').textContent = numbers.format(a.accumulation[i]);
  el('outlet').textContent = [o.col + 1, o.row + 1].join(', ');
  state.profile = longitudinalProfile(grid, a, i);
  el('pathCsv').disabled = false;
  el('pathInfo').textContent =
    state.profile.indices.length +
    ' 个像元 · 流路长度 ' +
    numbers.format(state.profile.length) +
    ' 坐标单位 · 棕色实线为原地面，蓝色虚线为填洼面。';
  profilePlot();
}
function refreshNetwork() {
  if (!state.a) return;
  const t = threshold();
  if (!state.network || t !== state.networkThreshold) {
    state.network = extractNetwork(state.grid, state.a, t);
    state.networkThreshold = t;
  }
  const n = state.network;
  el('networkInfo').textContent =
    '阈值 ' +
    t +
    ' 格 · ' +
    numbers.format(n.segmentCount) +
    ' 条河段 · ' +
    numbers.format(n.junctionCount) +
    ' 个交汇点 · 最高 Strahler ' +
    n.maxOrder +
    ' 级。';
}
function select(i) {
  if (!state.grid || !Number.isInteger(i) || i < 0 || i >= state.grid.elevation.length) return;
  state.selected = i;
  inspect();
  updateMap();
}
function paint(i) {
  if (state.sourceLoading || !valid(i) || state.mode === 'relief' || state.tool === 'inspect') return;
  const radius = el('radius'),
    strength = el('strength');
  if (
    !radius.checkValidity() ||
    !strength.checkValidity() ||
    radius.value === '' ||
    strength.value === ''
  ) {
    status('请检查画笔半径和中心幅度。', true);
    return;
  }
  if (
    state.editor.paint(
      i,
      Number(radius.value),
      Number(strength.value) * (state.tool === 'raise' ? 1 : -1)
    )
  ) {
    state.selected = i;
    state.mesh = null;
    submit({ grid: state.grid, name: state.name });
  }
}
const map = mountMap(el('map'), { onPick: select, onPaint: paint });
function dispatch(job) {
  state.inFlight = true;
  if (!worker) worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    if (job.id === state.id) {
      state.sourceLoading = false;
      if (!data.ok) {
        status('计算失败：' + data.error, true);
      } else {
        const grid = data.grid || job.grid;
        if (job.replace) {
          state.grid = grid;
          state.editor = new TerrainEditor(grid);
          state.name = job.name;
          state.selected = job.select ?? -1;
          if (!valid(state.selected)) {
            const mid = Math.floor(grid.rows / 2) * grid.cols + Math.floor(grid.cols / 2);
            state.selected = valid(mid) ? mid : grid.elevation.findIndex((x) => x !== NODATA);
          }
        }
        state.a = data.result;
        state.revision++;
        state.mesh = null;
        state.network = null;
        state.networkThreshold = null;
        const s = data.summary;
        for (const [id, val] of [
          ['valid', s.validCells],
          ['raised', s.filledCells],
          ['largest', s.largestBasinCells],
        ])
          el(id).textContent = numbers.format(val);
        el('deepest').textContent = numbers.format(s.maxFillMetres) + ' m';
        const ref=grid.geoTIFF;
        el('extent').textContent = grid.cols + ' × ' + grid.rows + ' · 格距 ' + grid.cellSize+
          (ref?' · '+(ref.epsg?'EPSG:'+ref.epsg:'本地坐标')+' · '+(ref.rasterType===2?'像元中心':'像元区域'):'');
        el('undo').disabled = !state.editor.past.length;
        el('redo').disabled = !state.editor.future.length;
        inspect();
        updateMap();
        refreshNetwork();
        status(state.name + ' · ' + s.outlets + ' 个出口，分析完成。');
      }
    }
    state.inFlight = false;
    if (state.pending) {
      const next = state.pending;
      state.pending = null;
      dispatch(next);
    }
  };
  worker.onerror = (e) => {
    worker.terminate();
    worker = null;
    state.inFlight = false;
    state.sourceLoading = false;
    status('计算模块未能启动：' + e.message, true);
    if (state.pending) {
      const next = state.pending;
      state.pending = null;
      dispatch(next);
    }
  };
  worker.postMessage(
    job.file
      ? { id: job.id, file: job.file }
      : {
          id: job.id,
          grid: {
            cols: job.grid.cols,
            rows: job.grid.rows,
            cellSize: job.grid.cellSize,
            elevation: job.grid.elevation,
          },
        }
  );
}
function submit(job) {
  job.id = ++state.id;
  state.sourceLoading = !!job.replace;
  status('计算填洼、汇流方向和出口…');
  if (state.inFlight) state.pending = job;
  else dispatch(job);
}
for (const slug of ['modes', 'tools']) {
  const attr = slug === 'modes' ? 'mode' : 'tool';
  for (const b of el(slug).querySelectorAll('button'))
    b.onclick = () => {
      for (const other of el(slug).querySelectorAll('button'))
        other.setAttribute('aria-pressed', String(other === b));
      state[attr] = b.dataset[attr];
      updateMap();
    };
}
el('streams').onchange = updateMap;
el('streamMin').onchange = () => {
  updateMap();
  refreshNetwork();
};
el('angle').oninput = updateMap;
el('exaggeration').oninput = updateMap;
el('radius').onchange = updateMap;
new ResizeObserver(() => {
  if (state.mode === 'relief') updateMap();
}).observe(el('relief'));
new ResizeObserver(profilePlot).observe(el('profile'));
el('undo').onclick = () => {
  if (!state.sourceLoading && state.editor?.undo()) submit({ grid: state.grid, name: state.name });
};
el('redo').onclick = () => {
  if (!state.sourceLoading && state.editor?.redo()) submit({ grid: state.grid, name: state.name });
};
el('open').onclick = () => el('file').click();
el('file').onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) submit({ file, name: file.name, replace: true });
};
function demo() {
  const grid = makeTerrain();
  submit({ grid, name: '合成河谷', replace: true, select: 55 * grid.cols + 27 });
}
el('demo').onclick = demo;
el('help').onclick = () => el('info').showModal();
function download(name, text, type = 'text/plain') {
  const binary=text instanceof Uint8Array;
  const parts = typeof text === 'string' || binary ? [text] : text;
  const url = URL.createObjectURL(new Blob(parts, { type: binary?type:type + ';charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function withAnalysis(fn) {
  if (state.inFlight || !state.a) {
    status('请等当前地形计算完成。');
    return;
  }
  try {
    fn();
  } catch (error) {
    status('无法导出：' + error.message, true);
  }
}
el('pathCsv').onclick = () =>
  withAnalysis(() => {
    if (state.profile)
      download('basinsketch-flowpath.csv', profileCSVChunks(state.grid, state.profile), 'text/csv');
  });
el('netCSV').onclick = () =>
  withAnalysis(() => {
    refreshNetwork();
    download('basinsketch-streams.csv', networkCSVChunks(state.grid, state.network), 'text/csv');
  });
el('netWKT').onclick = () =>
  withAnalysis(() => {
    refreshNetwork();
    download('basinsketch-streams.wkt', networkWKTChunks(state.grid, state.network));
  });
el('export').onclick = () =>
  withAnalysis(() => {
    const layer = el('layer').value,
      g = state.grid,
      a = state.a;
    const text =
      layer === 'original'
        ? writeASCII(g)
        : layer === 'filled'
          ? writeASCII({ ...g, elevation: a.filled })
          : layer === 'depth'
            ? integerASCII(g, a.depth, 100)
            : integerASCII(g, layer === 'basins' ? a.labels : a.accumulation);
    download('basinsketch-' + layer + '.asc', text);
  });
el('tiffExport').onclick=()=>withAnalysis(()=>{
  const layer=el('layer').value;
  download('basinsketch-'+layer+'.tif',writeGeoTIFF(state.grid,state.a,layer),'image/tiff');
});
demo();
