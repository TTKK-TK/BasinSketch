import { downstream, NODATA } from './kernel.mjs';

const limited = (v, low, high) => Math.max(low, Math.min(high, v));
const modes = new Set(['elevation', 'filled', 'depth', 'accumulation', 'basins']);
const names = {
  elevation: '原始高程',
  filled: '填洼后高程',
  depth: '填洼深度',
  accumulation: '汇流累积',
  basins: '出口分区',
};
const heightColors = [
  [46, 85, 90],
  [75, 128, 112],
  [138, 165, 125],
  [201, 190, 136],
  [175, 149, 111],
  [232, 216, 184],
  [248, 243, 221],
];
const depthColors = [
  [200, 231, 221],
  [130, 203, 194],
  [72, 161, 166],
  [44, 114, 142],
  [26, 69, 100],
];
const flowColors = [
  [235, 231, 207],
  [207, 223, 190],
  [146, 199, 175],
  [73, 166, 159],
  [39, 111, 141],
  [30, 65, 109],
];
let mounted = 0;

function ramp(stops) {
  const colors = [];
  for (let k = 0; k < 256; k++) {
    const pos = (k / 255) * (stops.length - 1),
      lo = Math.floor(pos),
      hi = Math.min(stops.length - 1, lo + 1);
    colors.push(stops[lo].map((v, i) => Math.round(v + (stops[hi][i] - v) * (pos - lo))));
  }
  return colors;
}
const ramps = {
  elevation: ramp(heightColors),
  filled: ramp(heightColors),
  depth: ramp(depthColors),
  accumulation: ramp(flowColors),
};
const basinPalette = Array.from({ length: 256 }, (_, i) => {
  const a = i * 2.399963229728653;
  return [0, 2.0944, 4.1888].map((phase) => Math.round(172 + 54 * Math.cos(a + phase)));
});
function basinColor(id) {
  let bits = Math.imul(id ^ (id >>> 16), 0x45d9f3b);
  bits = Math.imul(bits ^ (bits >>> 16), 0x45d9f3b);
  return basinPalette[(bits ^ (bits >>> 16)) & 255];
}
const css = (rgb) => 'rgb(' + rgb.join(',') + ')';

/** Exact drawn rectangle in CSS pixels; the cells stay square. */
export function layoutMap(width, height, cols, rows) {
  const mx = Math.min(14, width * 0.04),
    top = Math.min(12, height * 0.05);
  const bottom = Math.min(42, height * 0.2);
  const scale = Math.max(0, Math.min((width - 2 * mx) / cols, (height - top - bottom) / rows));
  const w = scale * cols,
    h = scale * rows;
  return { x: (width - w) / 2, y: top + (height - top - bottom - h) / 2, w, h, scale, cols, rows };
}

export function cellAt(map, x, y) {
  if (
    !map ||
    map.scale <= 0 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < map.x ||
    y < map.y ||
    x >= map.x + map.w ||
    y >= map.y + map.h
  )
    return -1;
  const c = Math.min(map.cols - 1, Math.floor((x - map.x) / map.scale));
  const r = Math.min(map.rows - 1, Math.floor((y - map.y) / map.scale));
  return r * map.cols + c;
}

function center(map, index) {
  return [
    map.x + ((index % map.cols) + 0.5) * map.scale,
    map.y + (Math.floor(index / map.cols) + 0.5) * map.scale,
  ];
}

function rangeOf(values, mask) {
  let min = Infinity,
    max = -Infinity,
    missing = 0;
  for (let i = 0; i < values.length; i++) {
    if (mask[i] === NODATA) {
      missing++;
      continue;
    }
    min = Math.min(min, values[i]);
    max = Math.max(max, values[i]);
  }
  return { min, max, missing };
}

function shading(grid, field) {
  const { cols, rows, cellSize } = grid;
  const light = new Uint8Array(field.length);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      const i = y * cols + x,
        z = field[i];
      if (z === NODATA) {
        light[i] = 128;
        continue;
      }
      const e = x + 1 < cols && field[i + 1] !== NODATA,
        w = x > 0 && field[i - 1] !== NODATA;
      const n = y > 0 && field[i - cols] !== NODATA,
        s = y + 1 < rows && field[i + cols] !== NODATA;
      const east =
        ((e ? field[i + 1] : z) - (w ? field[i - 1] : z)) /
        Math.max(1, Number(e) + Number(w)) /
        cellSize /
        100;
      const north =
        ((n ? field[i - cols] : z) - (s ? field[i + cols] : z)) /
        Math.max(1, Number(n) + Number(s)) /
        cellSize /
        100;
      // Normal = (-east,-north,1), illumination 45° above the northwest.
      const illumination = (0.5 * east - 0.5 * north + Math.SQRT1_2) / Math.hypot(east, north, 1);
      light[i] = Math.round(128 * (0.65 + 0.5 * Math.max(0, illumination)));
    }
  return light;
}

function nice(target, roundUp = true) {
  if (!(target > 0)) return 1;
  const scaling = 10 ** Math.floor(Math.log10(target)),
    t = target / scaling;
  return (roundUp ? [1, 2, 5, 10].find((n) => n >= t) : [10, 5, 2, 1].find((n) => n <= t)) * scaling;
}

function pixelCanvas(document, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function paintRaster(doc, grid, field, mode, range, elevationRange, shade) {
  const canvas = pixelCanvas(doc, grid.cols, grid.rows),
    ctx = canvas.getContext('2d');
  const image = ctx.createImageData(grid.cols, grid.rows),
    data = image.data;
  for (let i = 0; i < field.length; i++) {
    let color,
      f = shade[i] / 128;
    if (grid.elevation[i] === NODATA) {
      const alternate = (((i % grid.cols) + Math.floor(i / grid.cols)) & 3) < 2;
      color = alternate ? [144, 148, 143] : [177, 180, 173];
      f = 1;
    } else if (mode === 'basins') {
      color = basinColor(field[i]);
      f = 0.63 + 0.37 * f;
    } else if (mode === 'depth' && field[i] === 0) {
      color = [218, 218, 196];
      f = 0.45 + 0.55 * f;
    } else {
      let fraction;
      if (mode === 'accumulation') {
        fraction = Math.log(Math.max(1, field[i])) / Math.max(1e-12, Math.log(Math.max(1, range.max)));
        f = 0.7 + 0.3 * f;
      } else if (mode === 'depth') {
        fraction = field[i] / Math.max(1, range.max);
        f = 0.8 + 0.2 * f;
      } else {
        fraction =
          (field[i] - elevationRange.min) / Math.max(1, elevationRange.max - elevationRange.min);
      }
      color = ramps[mode][limited(Math.round(fraction * 255), 0, 255)];
    }
    const offset = 4 * i;
    data[offset] = color[0] * f;
    data[offset + 1] = color[1] * f;
    data[offset + 2] = color[2] * f;
    data[offset + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function samples(n, stride) {
  const out = [];
  for (let i = 0; i < n; i += stride) out.push(i);
  if (out.at(-1) !== n - 1) out.push(n - 1);
  return out;
}

function contourSegments(grid, field, range) {
  const step = Math.max(1, nice((range.max - range.min) / 9));
  if (!(range.max > range.min) || grid.cols < 2 || grid.rows < 2) return { step, lines: [] };
  let stride = Math.max(1, Math.ceil(Math.max(grid.cols, grid.rows) / 220));
  for (;;) {
    const xs = samples(grid.cols, stride),
      ys = samples(grid.rows, stride),
      lines = [];
    outer: for (let j = 1; j < ys.length; j++)
      for (let i = 1; i < xs.length; i++) {
        const x0 = xs[i - 1],
          x1 = xs[i],
          y0 = ys[j - 1],
          y1 = ys[j];
        if (range.missing) {
          let gap = false;
          for (let y = y0; y <= y1 && !gap; y++)
            for (let x = x0; x <= x1; x++) {
              if (field[y * grid.cols + x] === NODATA) {
                gap = true;
                break;
              }
            }
          if (gap) continue;
        }
        const z = [
          field[y0 * grid.cols + x0],
          field[y0 * grid.cols + x1],
          field[y1 * grid.cols + x1],
          field[y1 * grid.cols + x0],
        ];
        const lo = Math.min(...z),
          hi = Math.max(...z);
        const corners = [
          [x0 + 0.5, y0 + 0.5],
          [x1 + 0.5, y0 + 0.5],
          [x1 + 0.5, y1 + 0.5],
          [x0 + 0.5, y1 + 0.5],
        ];
        for (let level = (Math.floor(lo / step) + 1) * step; level <= hi; level += step) {
          const hits = [];
          for (let k = 0; k < 4; k++) {
            const l = (k + 1) % 4;
            if (z[k] < level === z[l] < level) continue;
            const t = (level - z[k]) / (z[l] - z[k]);
            hits.push([
              corners[k][0] + t * (corners[l][0] - corners[k][0]),
              corners[k][1] + t * (corners[l][1] - corners[k][1]),
            ]);
          }
          if (hits.length === 2) lines.push(...hits[0], ...hits[1]);
          if (hits.length === 4) {
            // Bilinear centre breaks the ambiguous diagonal (saddle) case.
            const same = (z[0] + z[1] + z[2] + z[3]) / 4 >= level === z[0] >= level;
            for (const [a, b] of same
              ? [
                  [0, 1],
                  [2, 3],
                ]
              : [
                  [0, 3],
                  [1, 2],
                ])
              lines.push(...hits[a], ...hits[b]);
          }
          if (lines.length > 240_000) break outer;
        }
      }
    if (lines.length <= 240_000) return { step, lines: Float32Array.from(lines) };
    stride *= 2;
  }
}

function streamBins(grid, hydro) {
  const bins = Array.from({ length: 22 }, () => []);
  for (let i = 0; i < grid.elevation.length; i++) {
    const n = hydro.accumulation[i];
    if (n > 0 && grid.elevation[i] !== NODATA) bins[31 - Math.clz32(n)].push(i);
  }
  return bins;
}

function streamLayer(doc, grid, hydro, bins, minimum) {
  const list = [];
  for (let b = Math.max(0, 31 - Math.clz32(minimum)); b < bins.length; b++) {
    for (const index of bins[b]) if (hydro.accumulation[index] >= minimum) list.push(index);
  }
  if (list.length <= 32_000) return { list };
  // Very dense networks preserve occupied source cells in a transparent mask.
  const raster = pixelCanvas(doc, grid.cols, grid.rows),
    ctx = raster.getContext('2d');
  const image = ctx.createImageData(grid.cols, grid.rows);
  for (const i of list) image.data.set([20, 100, 137, 225], 4 * i);
  ctx.putImageData(image, 0, 0);
  return { raster };
}

function drawRivers(ctx, map, layer, hydro) {
  if (layer.raster) {
    ctx.drawImage(layer.raster, map.x, map.y, map.w, map.h);
    return;
  }
  ctx.lineWidth = limited(map.scale * 0.33, 0.85, 2.4);
  ctx.strokeStyle = '#246e89';
  ctx.fillStyle = '#246e89';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const i of layer.list) {
    const receiver = hydro.receiver[i];
    const [x, y] = center(map, i);
    if (receiver >= 0) {
      const [u, v] = center(map, receiver);
      ctx.moveTo(x, y);
      ctx.lineTo(u, v);
    } else ctx.fillRect(x - 0.7, y - 0.7, 1.4, 1.4);
  }
  ctx.stroke();
}

function scaleBar(ctx, map, grid) {
  if (map.w < 150 || map.h < 80) return;
  const target = Math.min(map.w * 0.23, 95);
  const distance = nice((target / map.scale) * grid.cellSize, false);
  const length = (distance / grid.cellSize) * map.scale;
  if (length < 12) return;
  const x = map.x + 8,
    y = map.y + map.h - 8;
  const label = grid.horizontalUnit === 'metre'
    ? (distance >= 1000 ? distance / 1000 + ' km' : Number(distance.toPrecision(4)) + ' m')
    : Number(distance.toPrecision(4)) + ' 坐标单位';
  const box = Math.max(length, ctx.measureText(label).width);
  ctx.fillStyle = 'rgba(250,248,233,.86)';
  ctx.fillRect(x - 3, y - 15, box + 7, 20);
  ctx.strokeStyle = '#293e39';
  ctx.fillStyle = '#293e39';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, y - 3);
  ctx.lineTo(x, y);
  ctx.lineTo(x + length, y);
  ctx.lineTo(x + length, y - 3);
  ctx.stroke();
  ctx.textAlign = 'left';
  ctx.fillText(label, x, y - 8);
}

function legend(ctx, width, height, mode, range, elevationRange, contour) {
  const y = height - 20,
    left = 12;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = '11px system-ui,sans-serif';
  ctx.fillStyle = '#243b36';
  ctx.fillText(names[mode], left, y);
  if (range.max < range.min) {
    ctx.fillText('全部为缺失格', left + 75, y);
    return;
  }
  const x = left + ctx.measureText(names[mode]).width + 12;
  if (mode === 'basins') {
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = css(basinColor(i + 1));
      ctx.fillRect(x + i * 12, y - 5, 10, 10);
    }
    ctx.fillStyle = '#394e44';
    ctx.fillText('按出口编号着色；颜色可能重复', x + 54, y, Math.max(20, width - x - 66));
    return;
  }
  const domain =
    mode === 'depth'
      ? [0, range.max]
      : mode === 'accumulation'
        ? [1, range.max]
        : [elevationRange.min, elevationRange.max];
  const fmt = (v) => (mode === 'accumulation' ? String(v) : Number((v / 100).toFixed(2)) + ' m');
  ctx.fillStyle = '#394e44';
  const from = fmt(domain[0]);
  ctx.fillText(from, x, y);
  const barX = x + ctx.measureText(from).width + 6;
  const barW = Math.max(28, Math.min(125, width * 0.23)),
    grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
  const stops = mode === 'depth' ? depthColors : mode === 'accumulation' ? flowColors : heightColors;
  stops.forEach((stop, i) => grad.addColorStop(i / (stops.length - 1), css(stop)));
  ctx.fillStyle = grad;
  ctx.fillRect(barX, y - 4, barW, 8);
  const to = fmt(domain[1]) + (mode === 'accumulation' ? ' 格 · 对数' : '');
  ctx.fillStyle = '#394e44';
  ctx.fillText(to, barX + barW + 6, y);
  const next = barX + barW + ctx.measureText(to).width + 23;
  if (contour && width - next > 108) {
    ctx.fillText('等高距 ' + fmt(contour.step), next, y);
  }
  if (range.missing && width - next > (contour ? 190 : 64)) {
    ctx.textAlign = 'right';
    ctx.fillText('▧ 无数据', width - 13, y);
    ctx.textAlign = 'left';
  }
}

function detail(grid, analysis, i) {
  const prefix = '列 ' + ((i % grid.cols) + 1) + '，行 ' + (Math.floor(i / grid.cols) + 1);
  if (grid.elevation[i] === NODATA) return prefix + ' · 无数据';
  return (
    prefix +
    ' · ' +
    (grid.elevation[i] / 100).toFixed(2) +
    ' m' +
    (analysis ? ' · 汇流 ' + analysis.accumulation[i] + ' 格' : '')
  );
}

export function mountMap(canvas, { onPick = () => {}, onPaint = () => {} } = {}) {
  const doc = canvas.ownerDocument,
    win = doc.defaultView,
    ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is unavailable.');
  const original = new Map(
    ['tabindex', 'role', 'aria-label', 'aria-describedby', 'title'].map((key) => [
      key,
      canvas.getAttribute(key),
    ]),
  );
  const cursorStyle = canvas.style.cursor;
  canvas.style.cursor = 'crosshair';
  if (!canvas.hasAttribute('tabindex')) canvas.setAttribute('tabindex', '0');
  if (!canvas.hasAttribute('role')) canvas.setAttribute('role', 'group');
  if (!canvas.hasAttribute('aria-label')) canvas.setAttribute('aria-label', '栅格地形图');
  const instructions = doc.createElement('span'),
    live = doc.createElement('span');
  instructions.id = 'basinsketch-map-keys-' + ++mounted;
  instructions.style.cssText =
    'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;';
  live.style.cssText = instructions.style.cssText;
  instructions.textContent = '方向键选格，Home 或 End 跳到首末格，Enter 应用当前工具。行号从北向南。';
  live.setAttribute('aria-live', 'polite');
  canvas.setAttribute(
    'aria-describedby',
    [original.get('aria-describedby'), instructions.id].filter(Boolean).join(' '),
  );
  doc.body.append(instructions, live);
  const staticView = pixelCanvas(doc, 1, 1),
    staticCtx = staticView.getContext('2d');
  const cache = new Map(),
    contours = new Map(),
    shades = new Map();
  let grid = null,
    hydro = null,
    revision,
    selected = -1,
    hover = -1,
    mode = 'elevation',
    tool = 'inspect';
  let radius = 0,
    streams = true,
    minimum = 32,
    map = null,
    sourceRange = null,
    bins = null,
    flowLayer = null;
  let path = null,
    savedLayout = null,
    dirty = true,
    dead = false,
    frame = 0;
  const listeners = [];
  function listen(target, type, fn) {
    target.addEventListener(type, fn);
    listeners.push(() => target.removeEventListener(type, fn));
  }
  function schedule() {
    if (!frame && !dead)
      frame = win.requestAnimationFrame(() => {
        frame = 0;
        draw();
      });
  }
  function base(display) {
    if (cache.has(display)) return cache.get(display);
    const field =
      display === 'elevation' ? grid.elevation : display === 'basins' ? hydro.labels : hydro[display];
    const terrainKey = display === 'filled' ? 'filled' : 'elevation';
    if (!shades.has(terrainKey))
      shades.set(terrainKey, shading(grid, terrainKey === 'filled' ? hydro.filled : grid.elevation));
    const range = display === 'elevation' ? sourceRange : rangeOf(field, grid.elevation);
    const raster = paintRaster(doc, grid, field, display, range, sourceRange, shades.get(terrainKey));
    let contour = null;
    if (display === 'elevation' || display === 'filled') {
      if (!contours.has(display)) contours.set(display, contourSegments(grid, field, range));
      contour = contours.get(display);
    }
    const result = { raster, range, contour };
    cache.set(display, result);
    return result;
  }
  function renderStatic(w, h, dprX, dprY) {
    const c = staticCtx;
    c.setTransform(dprX, 0, 0, dprY, 0, 0);
    c.clearRect(0, 0, w, h);
    c.fillStyle = '#efeee4';
    c.fillRect(0, 0, w, h);
    c.textBaseline = 'middle';
    c.font = '10px system-ui,sans-serif';
    if (!grid) {
      c.fillStyle = '#4a594e';
      c.fillText('等待地形数据', 14, h / 2);
      map = null;
      return;
    }
    map = layoutMap(w, h, grid.cols, grid.rows);
    const display = !hydro && mode !== 'elevation' ? 'elevation' : mode;
    const layer = base(display);
    c.imageSmoothingEnabled = false;
    c.drawImage(layer.raster, map.x, map.y, map.w, map.h);
    c.save();
    c.beginPath();
    c.rect(map.x, map.y, map.w, map.h);
    c.clip();
    if (layer.contour) {
      c.strokeStyle = 'rgba(56,62,42,.38)';
      c.lineWidth = 0.7;
      c.beginPath();
      const lines = layer.contour.lines;
      for (let i = 0; i < lines.length; i += 4) {
        c.moveTo(map.x + lines[i] * map.scale, map.y + lines[i + 1] * map.scale);
        c.lineTo(map.x + lines[i + 2] * map.scale, map.y + lines[i + 3] * map.scale);
      }
      c.stroke();
    }
    if (streams && hydro) {
      if (!bins) bins = streamBins(grid, hydro);
      if (!flowLayer || flowLayer.minimum !== minimum)
        flowLayer = { minimum, ...streamLayer(doc, grid, hydro, bins, minimum) };
      drawRivers(c, map, flowLayer, hydro);
    }
    c.restore();
    c.strokeStyle = '#7f8d78';
    c.lineWidth = 0.8;
    c.strokeRect(map.x, map.y, map.w, map.h);
    c.font = '10px ui-monospace,Consolas,monospace';
    scaleBar(c, map, grid);
    if (map.w >= 125 && map.h >= 80) {
      const nx = map.x + map.w - 15,
        ny = map.y + 16;
      c.fillStyle = 'rgba(250,248,233,.86)';
      c.fillRect(nx - 8, ny - 11, 16, 28);
      c.fillStyle = '#263b31';
      c.textAlign = 'center';
      c.fillText('N', nx, ny - 4);
      c.beginPath();
      c.moveTo(nx, ny + 1);
      c.lineTo(nx + 3, ny + 11);
      c.lineTo(nx, ny + 8);
      c.lineTo(nx - 3, ny + 11);
      c.closePath();
      c.fill();
      c.textAlign = 'left';
    }
    legend(c, w, h, display, layer.range, sourceRange, layer.contour);
  }
  function selectedPath() {
    if (path?.selected === selected) return path;
    const list = hydro && selected >= 0 ? downstream(selected, hydro.receiver) : [];
    path = { selected, list };
    if (list.length > 16_000) {
      const raster = pixelCanvas(doc, grid.cols, grid.rows),
        c = raster.getContext('2d'),
        pixels = c.createImageData(grid.cols, grid.rows);
      for (const i of list) pixels.data.set([255, 204, 64, 255], 4 * i);
      c.putImageData(pixels, 0, 0);
      path.raster = raster;
    }
    return path;
  }
  function overlays() {
    if (!grid || !map) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(map.x, map.y, map.w, map.h);
    ctx.clip();
    if (selected >= 0) {
      const route = selectedPath();
      if (route.raster) ctx.drawImage(route.raster, map.x, map.y, map.w, map.h);
      else if (route.list.length > 1) {
        ctx.beginPath();
        route.list.forEach((i, k) => {
          const [x, y] = center(map, i);
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(33,51,48,.86)';
        ctx.stroke();
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = '#ffd164';
        ctx.stroke();
      }
      const [x, y] = center(map, selected);
      ctx.beginPath();
      ctx.arc(x, y, limited(map.scale * 0.6, 4, 8), 0, 2 * Math.PI);
      ctx.strokeStyle = '#283d38';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#fff5c6';
      ctx.stroke();
    }
    if (tool !== 'inspect' && hover >= 0 && grid.elevation[hover] !== NODATA) {
      const [x, y] = center(map, hover);
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = tool === 'raise' ? '#773f0c' : '#134d68';
      ctx.beginPath();
      ctx.arc(x, y, Math.max(2, (radius + 0.5) * map.scale), 0, 2 * Math.PI);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }
  function draw() {
    if (dead) return;
    const rect = canvas.getBoundingClientRect(),
      w = Math.max(1, rect.width),
      h = Math.max(1, rect.height);
    const ratio = limited(win.devicePixelRatio || 1, 1, 3),
      bw = Math.max(1, Math.round(w * ratio)),
      bh = Math.max(1, Math.round(h * ratio));
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    if (staticView.width !== bw) staticView.width = bw;
    if (staticView.height !== bh) staticView.height = bh;
    const layoutId = [w, h, bw, bh].join(':');
    if (dirty || savedLayout !== layoutId) {
      renderStatic(w, h, bw / w, bh / h);
      dirty = false;
      savedLayout = layoutId;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(staticView, 0, 0);
    ctx.setTransform(bw / w, 0, 0, bh / h, 0, 0);
    overlays();
  }
  function pointerCell(event) {
    const rect = canvas.getBoundingClientRect();
    return cellAt(map, event.clientX - rect.left, event.clientY - rect.top);
  }
  function inspect(i) {
    if (!grid || i < 0 || i >= grid.elevation.length) return;
    selected = i;
    live.textContent = detail(grid, hydro, i);
    draw();
    onPick(i);
  }
  function apply(i) {
    if (!grid || i < 0 || i >= grid.elevation.length) return;
    if (tool === 'inspect') inspect(i);
    else if (grid.elevation[i] !== NODATA) {
      selected = i;
      live.textContent = detail(grid, hydro, i);
      draw();
      onPaint(i);
    }
  }
  listen(canvas, 'click', (e) => apply(pointerCell(e)));
  listen(canvas, 'pointermove', (e) => {
    const i = pointerCell(e);
    if (hover === i) return;
    hover = i;
    if (grid && i >= 0) canvas.title = detail(grid, hydro, i);
    else canvas.removeAttribute('title');
    if (tool !== 'inspect') schedule();
  });
  listen(canvas, 'pointerleave', () => {
    hover = -1;
    canvas.removeAttribute('title');
    if (tool !== 'inspect') schedule();
  });
  listen(canvas, 'keydown', (e) => {
    if (!grid) return;
    const i = selected >= 0 ? selected : 0,
      x = i % grid.cols,
      y = Math.floor(i / grid.cols);
    let target;
    switch (e.key) {
      case 'ArrowLeft':
        target = y * grid.cols + Math.max(0, x - 1);
        break;
      case 'ArrowRight':
        target = y * grid.cols + Math.min(grid.cols - 1, x + 1);
        break;
      case 'ArrowUp':
        target = Math.max(0, y - 1) * grid.cols + x;
        break;
      case 'ArrowDown':
        target = Math.min(grid.rows - 1, y + 1) * grid.cols + x;
        break;
      case 'Home':
        target = 0;
        break;
      case 'End':
        target = grid.elevation.length - 1;
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        apply(i);
        return;
      default:
        return;
    }
    e.preventDefault();
    hover = target;
    inspect(target);
  });
  const observer = win.ResizeObserver ? new win.ResizeObserver(schedule) : null;
  observer?.observe(canvas);
  listen(win, 'resize', schedule);
  draw();
  return {
    setData(next, analysis = null, options = {}) {
      if (dead) return;
      const changed = next !== grid || options.revision !== revision;
      if (
        next &&
        (!Number.isInteger(next.cols) ||
          !Number.isInteger(next.rows) ||
          next.cols < 1 ||
          next.rows < 1 ||
          next.elevation?.length !== next.cols * next.rows ||
          !(next.cellSize > 0))
      )
        throw new TypeError('Invalid elevation grid.');
      if (
        analysis &&
        (!next ||
          ['filled', 'depth', 'receiver', 'accumulation', 'labels'].some(
            (k) => analysis[k]?.length !== next.elevation.length,
          ))
      ) {
        throw new TypeError('Hydrology fields must match the active raster.');
      }
      if (changed) {
        grid = next;
        revision = options.revision;
        cache.clear();
        shades.clear();
        contours.clear();
        selected = -1;
        hover = -1;
        bins = null;
        flowLayer = null;
        path = null;
        dirty = true;
        sourceRange = grid ? rangeOf(grid.elevation, grid.elevation) : null;
      }
      if (hydro !== analysis) {
        hydro = analysis;
        for (const k of [...cache.keys()]) if (k !== 'elevation') cache.delete(k);
        shades.delete('filled');
        contours.delete('filled');
        bins = null;
        flowLayer = null;
        path = null;
        dirty = true;
      }
      const nextMode = options.mode ?? 'elevation',
        show = options.streams ?? true,
        min = options.streamMin ?? 32;
      if (!modes.has(nextMode) || !Number.isInteger(min) || min < 1)
        throw new TypeError('Invalid map mode or stream threshold.');
      if (nextMode !== mode || show !== streams || min !== minimum) dirty = true;
      mode = nextMode;
      streams = show;
      minimum = min;
      tool = options.tool ?? 'inspect';
      radius = limited(Number(options.radius) || 0, 0, 24);
      if (!['inspect', 'raise', 'lower'].includes(tool)) throw new TypeError('Unknown map tool.');
      if ('selected' in options)
        selected =
          Number.isInteger(options.selected) &&
          grid &&
          options.selected >= 0 &&
          options.selected < grid.elevation.length
            ? options.selected
            : -1;
      draw();
    },
    destroy() {
      if (dead) return;
      dead = true;
      observer?.disconnect();
      if (frame) win.cancelAnimationFrame(frame);
      for (const remove of listeners) remove();
      for (const [key, value] of original) {
        if (value === null) canvas.removeAttribute(key);
        else canvas.setAttribute(key, value);
      }
      canvas.style.cursor = cursorStyle;
      instructions.remove();
      live.remove();
      cache.clear();
      contours.clear();
      shades.clear();
      grid = null;
      hydro = null;
      path = null;
      bins = null;
      flowLayer = null;
    },
  };
}
