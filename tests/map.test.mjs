import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { NODATA } from '../web/grid.mjs';
import { cellAt, layoutMap, mountMap } from '../web/map.mjs';

function small() {
  const grid = {
    cols: 3,
    rows: 2,
    cellSize: 25,
    elevation: Int32Array.of(1000, 1100, 1350, NODATA, 1050, 700),
  };
  const hydro = {
    filled: Int32Array.of(1000, 1100, 1350, NODATA, 1050, 1000),
    depth: Int32Array.of(0, 0, 0, NODATA, 0, 300),
    receiver: Int32Array.of(-1, 0, 1, -2, 0, 4),
    accumulation: Int32Array.of(5, 2, 1, 0, 2, 1),
    labels: Int32Array.of(0, 0, 0, -2, 0, 0),
  };
  return { grid, hydro };
}

class Element extends EventTarget {
  style = {};
  attributes = new Map();
  children = [];
  textContent = '';
  getAttribute(k) {
    return this.attributes.get(k) ?? null;
  }
  hasAttribute(k) {
    return this.attributes.has(k);
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
  }
  removeAttribute(k) {
    this.attributes.delete(k);
  }
  append(...items) {
    this.children.push(...items);
  }
  remove() {
    this.removed = true;
  }
}
function surface(w = 530, h = 290) {
  const rasters = [],
    calls = [];
  function canvas() {
    const el = new Element();
    const core = {
      measureText: (s) => ({ width: String(s).length * 6 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData(image) {
        rasters.push(image);
      },
      drawImage(...args) {
        calls.push(['drawImage', ...args]);
      },
    };
    el.getContext = () =>
      new Proxy(core, {
        get(obj, k) {
          if (k in obj) return obj[k];
          return (...args) => calls.push([k, ...args]);
        },
      });
    return el;
  }
  const win = new Element(),
    body = new Element(),
    target = canvas();
  win.devicePixelRatio = 2;
  win.requestAnimationFrame = () => 1;
  win.cancelAnimationFrame = () => {};
  target.ownerDocument = {
    body,
    defaultView: win,
    createElement: (name) => (name === 'canvas' ? canvas() : new Element()),
  };
  target.getBoundingClientRect = () => ({ left: 20, top: 50, width: w, height: h });
  const geometry = layoutMap(w, h, 3, 2);
  function fire(type, fields = {}) {
    const ev = Object.assign(new Event(type, { cancelable: true }), fields);
    target.dispatchEvent(ev);
    return ev;
  }
  function click(i) {
    const col = i % geometry.cols,
      row = Math.floor(i / geometry.cols);
    fire('click', {
      clientX: 20 + geometry.x + (col + 0.5) * geometry.scale,
      clientY: 50 + geometry.y + (row + 0.5) * geometry.scale,
    });
  }
  return { target, body, rasters, calls, fire, click };
}

test('map coordinates use square cells, northern row zero and exclusive outer edges', () => {
  for (const [width, height, cols, rows] of [
    [700, 370, 110, 78],
    [235, 640, 3, 14],
    [700, 270, 1, 1],
    [260, 320, 1200, 1],
  ]) {
    const m = layoutMap(width, height, cols, rows);
    assert.ok(Math.abs(m.w / m.h - cols / rows) < 1e-9);
    assert.ok(m.x >= 0 && m.y >= 0 && m.x + m.w <= width && m.y + m.h <= height);
    assert.equal(cellAt(m, m.x + 0.5 * m.scale, m.y + 0.5 * m.scale), 0);
    assert.equal(cellAt(m, m.x + (cols - 0.5) * m.scale, m.y + (rows - 0.5) * m.scale), cols * rows - 1);
    assert.equal(cellAt(m, m.x + m.w, m.y + m.h * 0.5), -1);
    assert.equal(cellAt(m, m.x - 0.01, m.y + m.h * 0.5), -1);
    assert.equal(cellAt(m, NaN, m.y), -1);
  }
});

test('cell picking, brush clicks, keyboard movement and cleanup have independent effects', () => {
  const ui = surface(),
    { grid, hydro } = small(),
    picks = [],
    paints = [];
  ui.target.setAttribute('aria-label', '保留标签');
  const map = mountMap(ui.target, { onPick: (i) => picks.push(i), onPaint: (i) => paints.push(i) });
  map.setData(grid, hydro, { selected: 0, streams: false });
  assert.deepEqual([ui.target.width, ui.target.height], [1060, 580]);
  ui.click(0);
  ui.click(3);
  ui.fire('click', { clientX: 0, clientY: 0 });
  assert.deepEqual(picks, [0, 3]);
  map.setData(grid, hydro, { tool: 'raise', selected: 0, radius: 2 });
  ui.click(3);
  ui.click(4);
  assert.deepEqual(paints, [4]);
  ui.fire('keydown', { key: 'End' });
  ui.fire('keydown', { key: 'Enter' });
  assert.deepEqual(picks, [0, 3, 5]);
  assert.deepEqual(paints, [4, 5]);
  ui.fire('keydown', { key: 'ArrowUp' });
  assert.equal(picks.at(-1), 2);
  map.destroy();
  ui.click(1);
  assert.deepEqual(paints, [4, 5]);
  assert.equal(ui.target.getAttribute('aria-label'), '保留标签');
  assert.equal(ui.target.getAttribute('tabindex'), null);
  assert.ok(ui.body.children.every((item) => item.removed));
});

test('native raster colors distinguish masks and thematic modes; selection and stream thresholds reuse cached terrain', () => {
  const ui = surface(),
    { grid, hydro } = small();
  const view = mountMap(ui.target);
  view.setData(grid, hydro, { mode: 'elevation', streams: false, selected: 1 });
  assert.equal(ui.rasters.length, 1);
  const pixel = (image, i) => [...image.data.slice(i * 4, i * 4 + 4)];
  const bad = pixel(ui.rasters[0], 3);
  for (const selected of [2, 0, 4, 1])
    view.setData(grid, hydro, { mode: 'elevation', streams: true, streamMin: selected + 1, selected });
  assert.equal(ui.rasters.length, 1, 'Moving selection must not recolor the terrain cells');
  for (const mode of ['filled', 'depth', 'accumulation', 'basins']) {
    view.setData(grid, hydro, { mode, streams: false });
    assert.deepEqual(pixel(ui.rasters.at(-1), 3), bad);
  }
  assert.equal(ui.rasters.length, 5);
  assert.notDeepEqual(pixel(ui.rasters[0], 5), pixel(ui.rasters[2], 5));
  view.setData(grid, hydro, { mode: 'elevation', streams: false });
  assert.equal(ui.rasters.length, 5);
  grid.elevation[5] = 0;
  view.setData(grid, null, { revision: 1, streams: false, selected: 0 });
  assert.equal(ui.rasters.length, 6, 'In-place edits invalidate raster cache with revision');
  assert.throws(() => view.setData(grid, { ...hydro, labels: [] }), /match/);
  view.destroy();
});

test('a million-cell constant raster is rasterized once across multiple selection updates', () => {
  const ui = surface(360, 290),
    n = 1024 * 1024;
  const grid = { cols: 1024, rows: 1024, cellSize: 10, elevation: new Int32Array(n).fill(3200) };
  const view = mountMap(ui.target);
  view.setData(grid, null, { streams: false });
  for (const selected of [0, 1, 50000, n - 1]) view.setData(grid, null, { streams: false, selected });
  assert.equal(ui.rasters.length, 1);
  assert.equal(ui.rasters[0].data.length, 4 * n);
  view.destroy();
});

test('actual Chromium pixels preserve cell boundaries; the demo renders a real wasm route and accepts mouse and keyboard', async (t) => {
  let chromium;
  try {
    ({ chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright'));
  } catch {
    t.skip('Install optional Playwright for the real-canvas checks.');
    return;
  }
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.BROWSER_BIN || undefined,
    });
  } catch (error) {
    if (process.env.BROWSER_BIN || process.env.PLAYWRIGHT_MODULE) throw error;
    t.skip('Install Playwright Chromium or set BROWSER_BIN.');
    return;
  }
  const modules = new Map();
  for (const name of ['map.mjs', 'grid.mjs', 'kernel.mjs', 'basin.wasm'])
    modules.set('/' + name, await readFile(new URL('../web/' + name, import.meta.url)));
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0}canvas{display:block;width:730px;height:480px}</style>
  <canvas></canvas><script type="module">
    import {mountMap,layoutMap} from './map.mjs';import{makeTerrain}from'./grid.mjs';import{createKernel}from'./kernel.mjs';
    let g=makeTerrain(),kernel=await createKernel(),a=kernel(g);
    const cv=document.querySelector('canvas');window.picks=[];window.paints=[];window.map=mountMap(cv,{onPick:i=>picks.push(i),onPaint:i=>paints.push(i)});
    window.draw=(mode='elevation')=>map.setData(g,a,{mode,streams:true,streamMin:60,selected:g.landmarks.depression.row*g.cols+g.landmarks.depression.col});
    window.geometry=()=>layoutMap(cv.clientWidth,cv.clientHeight,g.cols,g.rows);
    window.small=()=>{g={cols:3,rows:2,cellSize:20,elevation:Int32Array.of(1000,500,0,-2147483648,100,300)};a=kernel(g);a.depth=Int32Array.of(0,100,1000,-2147483648,100,0);map.setData(g,a,{mode:'depth',streams:false,tool:'inspect'});};
    window.brush=()=>map.setData(g,a,{mode:'depth',streams:false,tool:'lower',radius:1});draw();window.ready=true;
  </script>`;
  const host = createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(html);
    } else if (modules.has(req.url)) {
      res.setHeader('Content-Type', req.url.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
      res.end(modules.get(req.url));
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  try {
    host.listen(0, '127.0.0.1');
    await once(host, 'listening');
    const page = await browser.newPage({ viewport: { width: 760, height: 500 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + host.address().port);
    await page.waitForFunction(() => window.ready);
    const canvas = page.locator('canvas');
    for (const mode of ['elevation', 'depth', 'accumulation', 'basins', 'filled']) {
      await page.evaluate((mode) => draw(mode), mode);
      const pixels = await canvas.evaluate((c) => {
        const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
        let terrain = 0,
          gold = 0;
        for (let i = 0; i < data.length; i += 16) {
          if (data[i + 3] === 255 && data[i] < 205 && data[i + 1] > 50 && data[i + 2] > 40) terrain++;
          if (data[i] > 240 && data[i + 1] > 185 && data[i + 1] < 220 && data[i + 2] < 139) gold++;
        }
        return { terrain, gold, width: c.width, height: c.height };
      });
      assert.deepEqual([pixels.width, pixels.height], [1460, 960]);
      assert.ok(
        pixels.terrain > 1000 && pixels.gold > 3,
        'Original data and selected downstream route must visibly render in ' + mode,
      );
      if (process.env.BASINSKETCH_MAP_SCREENSHOT_DIR) {
        await mkdir(process.env.BASINSKETCH_MAP_SCREENSHOT_DIR, { recursive: true });
        await canvas.screenshot({
          path: join(process.env.BASINSKETCH_MAP_SCREENSHOT_DIR, 'map-' + mode + '.png'),
        });
      }
    }
    await page.evaluate(() => small());
    const rect = await page.evaluate(() => geometry());
    const point = (c, r) => ({ x: rect.x + (c + 0.5) * rect.scale, y: rect.y + (r + 0.5) * rect.scale });
    const p = point(1, 0);
    await page.mouse.click(p.x, p.y);
    await page.keyboard.press('ArrowDown');
    assert.deepEqual(await page.evaluate(() => picks), [1, 4]);
    const boundary = rect.x + rect.scale,
      y = rect.y + rect.scale * 0.3;
    const colors = await canvas.evaluate(
      (c, { boundary, y }) => {
        const ctx = c.getContext('2d');
        return [-3, -2, 2, 3].map((d) => [
          ...ctx.getImageData(Math.round(2 * boundary) + d, Math.round(2 * y), 1, 1).data,
        ]);
      },
      { boundary, y },
    );
    assert.deepEqual(colors[0], colors[1]);
    assert.deepEqual(colors[2], colors[3]);
    assert.notDeepEqual(colors[1], colors[2]);
    await page.evaluate(() => brush());
    const gap = point(0, 1),
      ok = point(2, 0);
    await page.mouse.click(gap.x, gap.y);
    await page.mouse.click(ok.x, ok.y);
    assert.deepEqual(await page.evaluate(() => paints), [2]);
    await canvas.evaluate((c) => {
      c.style.width = '315px';
      c.style.height = '420px';
    });
    await page.waitForFunction(() => document.querySelector('canvas').width === 630);
    const resized = await page.evaluate(() => geometry());
    assert.ok(Math.abs(resized.w / resized.h - 1.5) < 1e-8);
    await page.mouse.click(resized.x + 0.5 * resized.scale, resized.y + 0.5 * resized.scale);
    assert.equal(await page.evaluate(() => paints.at(-1)), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    if (host.listening) await new Promise((done) => host.close(done));
  }
});
