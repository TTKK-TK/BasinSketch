import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { NODATA, parseASCII } from '../web/grid.mjs';
import { layoutMap } from '../web/map.mjs';
import {readGeoTIFF,writeGeoTIFF} from '../web/geotiff.mjs';
import {createKernel} from '../web/kernel.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const project = fileURLToPath(new URL('../', import.meta.url));
const captureDir = process.env.BASINSKETCH_SCREENSHOT_DIR;
const suppliedURL = process.env.BASINSKETCH_TEST_URL;
const fixture = [
  'ncols 5',
  'nrows 5',
  'xllcenter 105',
  'yllcenter 205',
  'cellsize 10',
  'NODATA_value -9999',
  '0 0 0 0 -9999',
  '0 10 10 10 0',
  '0 10 1 10 0',
  '0 10 10 10 0',
  '0 0 0 0 0',
].join('\n');
const failures = [];
const browserTraffic = [];
let lastDownload = 0;

async function waitText(page, id, text) {
  await page.waitForFunction(
    ([id, text]) => document.getElementById(id).textContent.includes(text),
    [id, text]
  );
}

async function checkValues(page, values) {
  for (const [id, text] of Object.entries(values)) {
    assert.equal((await page.locator('#' + id).innerText()).trim(), text, id);
  }
}

async function setNumber(page, id, value) {
  const control = page.locator('#' + id);
  await control.fill(String(value));
  await control.press('Tab');
}

async function mode(page, name) {
  const button = page.locator('[data-mode="' + name + '"]');
  await button.click();
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
}

async function inspectCell(page, cols, rows, col, row, touch = false) {
  const canvas = page.locator('#map');
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  const map = layoutMap(box.width, box.height, cols, rows);
  const position = { x: map.x + (col + 0.5) * map.scale, y: map.y + (row + 0.5) * map.scale };
  if (touch) await canvas.tap({ position });
  else await canvas.click({ position });
}

// Compare successive paints within the same browser. Font and antialiasing differences
// between platforms should not turn an otherwise correct render into a golden-image failure.
function pixels(page, id) {
  return page.locator('#' + id).evaluate(async (canvas) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { width, height } = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    const colors = new Set();
    let hash = 2166136261;
    const stride = Math.max(1, Math.floor(Math.sqrt((width * height) / 45000)));
    for (let y = 0; y < height; y += stride) {
      for (let x = 0; x < width; x += stride) {
        const k = 4 * (y * width + x);
        const rgb = (data[k] << 16) | (data[k + 1] << 8) | data[k + 2];
        colors.add(rgb);
        hash = Math.imul(hash ^ rgb, 16777619);
      }
    }
    return { hash: hash >>> 0, colors: colors.size };
  });
}

async function saveScreenshot(page, filename) {
  if (!captureDir) return;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(1, 1);
  await page.screenshot({ path: join(captureDir, filename), animations: 'disabled' });
}

async function downloadBytes(page, selector, expectedFilename) {
  // Chromium rate-limits bursts of downloads. Clicks here run much faster than human input.
  const interval = 200 - (Date.now() - lastDownload);
  if (interval > 0) await sleep(interval);
  lastDownload = Date.now();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator(selector).click()]);
  assert.equal(download.suggestedFilename(), expectedFilename);
  const stream = await download.createReadStream();
  assert.ok(stream);
  const parts = [];
  for await (const part of stream) parts.push(part);
  assert.equal(await download.failure(), null);
  return Buffer.concat(parts);
}
async function downloadText(page, selector, expectedFilename) {
  return (await downloadBytes(page, selector, expectedFilename)).toString('utf8');
}

async function geoTiffChecks(page, url) {
  const source = await readFile(join(project, 'examples', 'terrace-utm.tif')),
    grid = await readGeoTIFF(source);
  const solve = await createKernel(await readFile(join(project, 'web', 'basin.wasm'))),
    analysis = solve(grid);
  const outDir = process.env.BASINSKETCH_GEOTIFF_DIR;
  if (outDir) await mkdir(outDir, { recursive: true });
  const upload = (selector, name, buffer) =>
    page.locator(selector).setInputFiles({ name, buffer: Buffer.from(buffer), mimeType: 'image/tiff' });
  const base = new URL(url.endsWith('/') ? url : url + '/');
  await page.setViewportSize({ width: 1360, height: 950 });
  await page.goto(base.href);
  await waitText(page, 'status', '分析完成');
  await upload('#file', 'terrace-utm.tif', source);
  await waitText(page, 'status', 'terrace-utm.tif');
  await checkValues(page, { valid: '764', raised: '29', deepest: '26 m' });
  await waitText(page, 'extent', 'EPSG:32633');
  await inspectCell(page, 32, 24, 9, 13);
  await checkValues(page, { coords: '10, 14', height: '126 m', filled: '152 m', depth: '26 m' });
  if (captureDir) await saveScreenshot(page, 'geotiff.png');
  for (const layer of ['original', 'filled', 'depth', 'accumulation', 'basins']) {
    await page.locator('#layer').selectOption(layer);
    const bytes = await downloadBytes(page, '#tiffExport', 'basinsketch-' + layer + '.tif');
    assert.ok(bytes.equals(writeGeoTIFF(grid, analysis, layer)), 'browser and Node export ' + layer);
    if (outDir) await writeFile(join(outDir, layer + '.tif'), bytes);
  }
  await setNumber(page, 'radius', 0);
  await setNumber(page, 'strength', 2);
  await page.locator('[data-tool=raise]').click();
  await inspectCell(page, 32, 24, 9, 13);
  await waitText(page, 'height', '128 m');
  await page.locator('#layer').selectOption('original');
  const edited = await downloadBytes(page, '#tiffExport', 'basinsketch-original.tif');
  const decoded = await readGeoTIFF(edited);
  assert.equal(decoded.geoTIFF.epsg, 32633);
  assert.equal(decoded.elevation[425], 12800);
  if (outDir) await writeFile(join(outDir, 'edited.tif'), edited);
  await page.locator('#undo').click();
  await waitText(page, 'height', '126 m');
  await upload('#file', 'broken.tif', source.subarray(0, 36));
  await page.waitForSelector('#status.error');
  await checkValues(page, { height: '126 m', valid: '764' });
  await page.setViewportSize({ width: 320, height: 800 });
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    'GeoTIFF label and download controls fit a narrow phone',
  );

  await page.goto(new URL('storage/', base).href);
  await waitText(page, 'status', '415');
  await upload('#upload', 'terrace-utm.tif', source);
  await waitText(page, 'status', 'terrace-utm.tif');
  await checkValues(page, { count: '1 处', total: '31,700 m³' });
  await page.goto(new URL('contrast/', base).href);
  await waitText(page, 'message', '双出口示例');
  await upload('#oldFile', 'before.tif', source);
  await upload('#newFile', 'after.tif', source);
  await page.locator('#compare').click();
  await waitText(page, 'message', '已比较');
  await checkValues(page, { moved: '0' });
  const geoTIFF = {
    ...grid.geoTIFF,
    epsg: 32733,
    keys: grid.geoTIFF.keys
      .filter((k) => ![1026, 3073].includes(k.id))
      .map((k) => (k.id === 3072 ? { ...k, value: [32733] } : k)),
  };
  await upload('#newFile', 'other-crs.tif', writeGeoTIFF({ ...grid, geoTIFF }));
  await page.locator('#compare').click();
  await waitText(page, 'message', 'identical CRS');
}

async function raster(page, layer) {
  await page.locator('#layer').selectOption(layer);
  return parseASCII(await downloadText(page, '#export', 'basinsketch-' + layer + '.asc'));
}

async function storageChecks(page, url) {
  await page.setViewportSize({width:1360,height:935});
  await page.goto(new URL('storage/', url.endsWith('/') ? url : url + '/').href);
  await waitText(page,'status','415');
  assert.equal(await page.locator('#count').textContent(),'5 处');
  assert.equal(await page.locator('#total').textContent(),'6,992,531.25 m³');
  assert.equal(await page.locator('#chosen').textContent(),'编号 5');
  assert.equal(await page.locator('#volume').textContent(),'6,460,243.75 m³');
  await saveScreenshot(page,'storage-desktop.png');
  const filled = await pixels(page,'map');
  await page.locator('#stage').press('Home');
  assert.equal(await page.locator('#volume').textContent(),'0 m³');
  assert.notEqual((await pixels(page,'map')).hash,filled.hash);
  await page.locator('#bowls').selectOption('2');
  assert.equal(await page.locator('#volume').textContent(),'509,568.75 m³');
  const map=page.locator('#map'),box=await map.boundingBox(),scale=Math.min(box.width/110,box.height/78);
  await map.click({position:{x:(box.width-110*scale)/2+27.5*scale,y:(box.height-78*scale)/2+55.5*scale}});
  assert.equal(await page.locator('#chosen').textContent(),'编号 5');
  let csv=await downloadText(page,'#saveList','demo-depressions.csv');
  assert.equal(csv.trim().split('\r\n').length,6);
  await page.locator('#upload').setInputFiles({name:'hand.asc',mimeType:'text/plain',buffer:Buffer.from(
    'ncols 4\nnrows 4\nxllcorner 0\nyllcorner 0\ncellsize 2\n5 5 5 5\n5 0 1 5\n5 1 3 5\n5 5 5 5')});
  await waitText(page,'status','hand.asc');
  await page.locator('#metres').fill('2');await page.locator('#metres').press('Tab');
  assert.equal(await page.locator('#volume').textContent(),'16 m·水平坐标单位²');
  assert.equal(await page.locator('#area').textContent(),'12 水平坐标单位² · 3 格');
  const storagePlot=await pixels(page,'curve');
  await page.locator('[data-plot=area]').click();
  assert.equal(await page.locator('[data-plot=area]').getAttribute('aria-pressed'),'true');
  assert.notEqual((await pixels(page,'curve')).hash,storagePlot.hash);
  await page.locator('[data-plot=storage]').click();
  csv=await downloadText(page,'#saveCurve','hand-storage-1.csv');
  assert.match(csv,/1,5,4,16,,1500,60/);
  await page.locator('#upload').setInputFiles({name:'bad.asc',mimeType:'text/plain',buffer:Buffer.from('bad')});
  await page.waitForSelector('#status.error');
  assert.equal(await page.locator('#chosen').textContent(),'编号 1');
  await page.locator('#upload').setInputFiles({name:'flat.asc',mimeType:'text/plain',buffer:Buffer.from(
    'ncols 2\nnrows 2\nxllcorner 0\nyllcorner 0\ncellsize 1\n0 0\n0 0')});
  await waitText(page,'status','flat.asc');
  assert.equal(await page.locator('#count').textContent(),'0 处');
  assert.ok(await page.locator('#saveCurve').isDisabled());
  const size=1024, rim=Array(size).fill('5').join(' ');
  const pits=Array.from({length:size},(_,x)=>x%2===1&&x<size-1?'0':'5').join(' ');
  const million=['ncols 1024','nrows 1024','xllcorner 0','yllcorner 0','cellsize 1',
    ...Array.from({length:size},(_,y)=>y%2===1&&y<size-1?pits:rim)].join('\n');
  await page.locator('#upload').setInputFiles({name:'million.asc',mimeType:'text/plain',buffer:Buffer.from(million)});
  await waitText(page,'status','million.asc');
  assert.equal(await page.locator('#count').textContent(),'261,121 处');
  assert.equal(await page.locator('#bowls option').count(),24);
  await page.locator('#number').fill('261121');await page.locator('#find button').click();
  assert.equal(await page.locator('#chosen').textContent(),'编号 261121');
  assert.equal(await page.locator('#volume').textContent(),'5 m·水平坐标单位²');
  await page.locator('#demo').click();await waitText(page,'status','415');
  for(const width of [390,320]){
    await page.setViewportSize({width,height:800});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'storage fits '+width+' px');
    await page.locator('#stage').press('ArrowLeft');
    assert.equal(await page.locator('#metres').inputValue(),width===390?'218.77':'218.76');
    if(width===390)await saveScreenshot(page,'storage-mobile.png');
  }
}

async function loadFile(page, name, contents) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#open').click()]);
  await chooser.setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(contents) });
}

function watch(context) {
  context.on('request', (req) => {
    if (/^https?:/.test(req.url())) browserTraffic.push({ method: req.method(), url: req.url() });
  });
  context.on('page', (page) => page.on('pageerror', (error) => failures.push(error.message)));
}

async function demoChecks(page) {
  await waitText(page, 'status', '分析完成');
  await checkValues(page, {
    valid: '8,580',
    raised: '415',
    deepest: '73.51 m',
    largest: '6,501',
    height: '145.27 m',
    filled: '218.78 m',
    coords: '28, 56',
    depth: '73.51 m',
  });
  await saveScreenshot(page, 'preview.png');
  await page.locator('#help').click();
  assert.equal(await page.locator('#info').isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#info').isVisible(), false);
  const hashes = new Set();
  for (const name of ['elevation', 'filled', 'depth', 'accumulation', 'basins']) {
    await mode(page, name);
    const { hash, colors } = await pixels(page, 'map');
    assert.ok(colors > 15, name + ' has visible color variation');
    hashes.add(hash);
  }
  assert.equal(hashes.size, 5, 'all five layers draw different pixels');
  await mode(page, 'elevation');
  const withStreams = (await pixels(page, 'map')).hash;
  await page.locator('#streams').uncheck();
  assert.notEqual((await pixels(page, 'map')).hash, withStreams);
  await page.locator('#streams').check();
  const defaultNetwork = await page.locator('#networkInfo').innerText();
  await setNumber(page, 'streamMin', 150);
  await waitText(page, 'networkInfo', '150');
  assert.notEqual(await page.locator('#networkInfo').innerText(), defaultNetwork);
  await setNumber(page, 'streamMin', 40);
  await mode(page, 'relief');
  assert.equal(await page.locator('#map').isVisible(), false);
  const relief = await pixels(page, 'relief');
  assert.ok(relief.colors > 30);
  await saveScreenshot(page, 'relief.png');
  await page.locator('#angle').press('End');
  const rotated = (await pixels(page, 'relief')).hash;
  assert.notEqual(rotated, relief.hash, 'rotating changes the rendered mesh');
  await page.locator('#exaggeration').press('Home');
  assert.notEqual((await pixels(page, 'relief')).hash, rotated, 'flattening changes the rendered mesh');
  await mode(page, 'elevation');
  await inspectCell(page, 110, 78, 58, 77);
  await checkValues(page, { coords: '59, 78', upstream: '6,501', outlet: '59, 78' });
  await page.locator('#map').press('ArrowLeft');
  await checkValues(page, { coords: '58, 78' });
}

async function editorAndFiles(page) {
  await loadFile(page, 'lake.asc', fixture);
  await waitText(page, 'status', 'lake.asc');
  await checkValues(page, {
    valid: '24',
    raised: '1',
    deepest: '9 m',
    height: '1 m',
    filled: '10 m',
    coords: '3, 3',
  });
  const original = await raster(page, 'original');
  const compare = parseASCII(fixture);
  assert.deepEqual(original.elevation, compare.elevation);
  assert.equal(original.xllCorner, 100);
  assert.equal(original.yllCorner, 200);
  assert.equal(original.cellSize, 10);
  const filled = await raster(page, 'filled'),
    depth = await raster(page, 'depth');
  assert.equal(filled.elevation[12], 1000);
  assert.equal(depth.elevation[12], 900);
  const accumulation = await raster(page, 'accumulation'),
    basins = await raster(page, 'basins');
  // parseASCII converts every plain decimal token to centimetres, including these count/ID layers.
  assert.ok(accumulation.elevation[12] >= 100);
  const outlet = basins.elevation[12] / 100;
  for (const grid of [original, filled, depth, accumulation, basins])
    assert.equal(grid.elevation[4], NODATA);
  const profile = await downloadText(page, '#pathCsv', 'basinsketch-flowpath.csv');
  const [columns, ...points] = profile.trim().split(/\r?\n/);
  assert.match(columns, /distance_grid_units,elevation_cm,filled_cm,fill_depth_cm/);
  assert.deepEqual(points[0].split(',').slice(0, 10), [
    '0',
    '12',
    '2',
    '2',
    '125',
    '225',
    '0',
    '100',
    '1000',
    '900',
  ]);
  assert.equal(Number(points.at(-1).split(',')[1]), outlet);
  await setNumber(page, 'streamMin', 1);
  const network = await downloadText(page, '#netCSV', 'basinsketch-streams.csv');
  assert.match(network, /start_upstream_cells,end_upstream_cells,wkt/);
  assert.match(network, /"LINESTRING \(/);
  const geometry = await downloadText(page, '#netWKT', 'basinsketch-streams.wkt');
  assert.match(geometry, /^MULTILINESTRING \(\(/);
  await setNumber(page, 'streamMin', 100);
  assert.equal(
    (await downloadText(page, '#netWKT', 'basinsketch-streams.wkt')).trim(),
    'MULTILINESTRING EMPTY'
  );

  await setNumber(page, 'radius', 0);
  await setNumber(page, 'strength', 2);
  await page.locator('[data-tool=raise]').click();
  await inspectCell(page, 5, 5, 2, 2);
  await waitText(page, 'height', '3 m');
  await checkValues(page, { depth: '7 m', deepest: '7 m' });
  const raised = await raster(page, 'original');
  const expected = compare.elevation.slice();
  expected[12] = 300;
  assert.deepEqual(raised.elevation, expected);
  await page.locator('#undo').click();
  await waitText(page, 'height', '1 m');
  assert.equal(await page.locator('#undo').isDisabled(), true);
  assert.deepEqual((await raster(page, 'original')).elevation, compare.elevation);
  await page.locator('#redo').click();
  await waitText(page, 'height', '3 m');
  assert.deepEqual((await raster(page, 'original')).elevation, expected);
  await page.locator('[data-tool=lower]').click();
  await page.locator('#map').press('Enter');
  await waitText(page, 'height', '1 m');
  await page.locator('[data-tool=inspect]').click();
  await inspectCell(page, 5, 5, 4, 0);
  await checkValues(page, { coords: '5, 1', height: '—' });
  await waitText(page, 'pathInfo', '无高程数据');
  assert.equal(await page.locator('#pathCsv').isDisabled(), true);
  await inspectCell(page, 5, 5, 2, 2);

  await loadFile(page, 'broken.asc', fixture.replace('ncols 5', 'ncols 6'));
  await page.waitForSelector('#status.error');
  await checkValues(page, { valid: '24', height: '1 m', deepest: '9 m' });
  assert.deepEqual((await raster(page, 'original')).elevation, compare.elevation);
  const empty = fixture
    .split('\n')
    .slice(0, 6)
    .concat(Array(5).fill('-9999 -9999 -9999 -9999 -9999'))
    .join('\n');
  await loadFile(page, 'empty.asc', empty);
  await waitText(page, 'status', 'empty.asc');
  await checkValues(page, { valid: '0', raised: '0', largest: '0', deepest: '0 m', height: '—' });
  assert.equal(await page.locator('#pathCsv').isDisabled(), true);
  assert.ok((await raster(page, 'original')).elevation.every((z) => z === NODATA));
  await page.locator('#demo').click();
  await waitText(page, 'status', '合成河谷');
  assert.equal(await page.locator('#undo').isDisabled(), true);
  await checkValues(page, { valid: '8,580', deepest: '73.51 m' });
}

async function mobileChecks(browser, url) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    acceptDownloads: true,
  });
  watch(context);
  try {
    const page = await context.newPage();
    await page.goto(url);
    await waitText(page, 'status', '分析完成');
    await saveScreenshot(page, 'mobile.png');
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await mode(page, 'accumulation');
      await inspectCell(page, 110, 78, 58, 77, true);
      await checkValues(page, { coords: '59, 78', upstream: '6,501' });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
        'map fits ' + width
      );
      await mode(page, 'relief');
      assert.ok((await pixels(page, 'relief')).colors > 30);
      await mode(page, 'elevation');
    }
    const longName = 'ridge'.repeat(40) + '.asc';
    await loadFile(page, longName, fixture);
    await waitText(page, 'status', longName);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      'long filename fits'
    );
    await inspectCell(page, 5, 5, 1, 1, true);
    await checkValues(page, { coords: '2, 2', height: '10 m' });
  } finally {
    await context.close();
  }
}

let server, browser;
try {
  let url = suppliedURL;
  if (!url) {
    server = spawn(process.execPath, ['tools/serve.mjs'], {
      cwd: project,
      env: { ...process.env, PORT: '0' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const [line] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(15000) });
    url = String(line).match(/https?:\/\/[^\s]+/)?.[0];
    assert.ok(url, 'server reported its URL');
  }
  if (captureDir) await mkdir(captureDir, { recursive: true });
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.BROWSER_BIN || undefined,
  });
  const context = await browser.newContext({
    viewport: { width: 1360, height: 960 },
    acceptDownloads: true,
    locale: 'zh-CN',
  });
  watch(context);
  const page = await context.newPage();
  await page.goto(url);
  await demoChecks(page);
  await editorAndFiles(page);
  await page.getByRole('link', { name: '比较两次地形的水路变化 ↗' }).click();
  await waitText(page, 'message', '双出口示例已计算');
  await checkValues(page, { moved: '25', where: '列、行 6, 4' });
  assert.match(await page.locator('#then').innerText(), /出口 1, 4/);
  assert.match(await page.locator('#now').innerText(), /出口 11, 4/);
  await page.locator('#gate').fill('16');
  await page.waitForFunction(() => document.querySelector('#moved').textContent === '0');
  await page.locator('#example').click();
  await page.waitForFunction(() => document.querySelector('#moved').textContent === '25');
  await page.locator('[data-mode="after"]').click();
  await page.locator('#changeMap').press('ArrowRight');
  await checkValues(page, { where: '列、行 7, 4' });
  await page.locator('#oldFile').setInputFiles(join(project, 'examples/saddle-east.asc'));
  await page.locator('#newFile').setInputFiles(join(project, 'examples/saddle-west.asc'));
  await page.locator('#compare').click();
  await waitText(page, 'message', '已比较');
  assert.match(await page.locator('#transfers').innerText(), /11, 4\s+1, 4\s+25/);
  await page.setViewportSize({ width: 320, height: 800 });
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'contrast fits 320px'
  );
  await storageChecks(page,url);
  await geoTiffChecks(page,url);
  await context.close();
  await mobileChecks(browser, url);
  const origin = new URL(url).origin;
  assert.ok(browserTraffic.some((r) => new URL(r.url).pathname.endsWith('/app.mjs')));
  assert.deepEqual(
    browserTraffic.filter((r) => r.method !== 'GET' || new URL(r.url).origin !== origin),
    [],
    'all observed HTTP traffic was same-origin GET'
  );
  assert.deepEqual(failures, [], 'browser page errors');
  console.log(
    'Desktop + mobile passed: terrain edits, relief, GeoTIFF import and five exports, CRS-aware contrast, million-cell storage and same-origin GET traffic.'
  );
} finally {
  try {
    await browser?.close();
  } finally {
    server?.kill();
  }
}
