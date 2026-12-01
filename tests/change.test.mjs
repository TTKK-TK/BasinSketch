import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHANGE,
  terrainSnapshot,
  compareTerrain,
  saddleTerrain,
  transferCSV,
  classificationASCII,
} from '../web/change.mjs';
import { parseASCII, writeASCII, NODATA, makeTerrain } from '../web/grid.mjs';
import { createKernel } from '../web/kernel.mjs';
import { runContrast } from '../tools/contrast.mjs';

const solve = await createKernel(await readFile(new URL('../web/basin.wasm', import.meta.url)));
const snapshot = (g) => terrainSnapshot(g, solve(g));
const changed = (a, b) => compareTerrain(snapshot(a), b, solve(b));

test('an 8 m manual cut switches the 5×5 interior to the lower east gate', () => {
  const a = saddleTerrain(),
    b = saddleTerrain(true),
    d = changed(a, b);
  assert.deepEqual(d.routes, [{ from: 33, to: 43, cells: 25 }]);
  for (let r = 1; r <= 5; r++)
    for (let c = 3; c <= 7; c++) assert.equal(d.classes[r * 11 + c], CHANGE.outlet);
  assert.equal(d.summary.changedOutlet, 25);
  assert.equal(d.summary.lowered, 1);
  assert.equal(d.summary.reducedFill, 25);
  assert.equal(d.summary.fillDeltaCmSum, -25 * 400);
  assert.equal(d.summary.groundDeltaCmSum, -800);
  assert.equal(transferCSV(d.routes, 11).trim().split(/\r?\n/)[1], '0,3,10,3,25');
  const inverse = changed(b, a);
  assert.deepEqual(inverse.routes, [{ from: 43, to: 33, cells: 25 }]);
  assert.equal(inverse.summary.fillDeltaCmSum, 10000);
});

test('equal edit and uniform vertical translation preserve the watershed topology', () => {
  const a = makeTerrain({ cols: 22, rows: 16 }),
    untouched = snapshot(a),
    first = solve(a);
  const zero = compareTerrain(untouched, a, first);
  assert.ok(zero.classes.every((x) => x === CHANGE.stable));
  for (let i = 0; i < a.elevation.length; i++) a.elevation[i] += 200;
  const d = compareTerrain(untouched, a, solve(a));
  assert.equal(untouched.elevation[0] + 200, a.elevation[0]);
  assert.equal(d.summary.raised, 22 * 16);
  assert.equal(d.summary.changedReceiver, 0);
  assert.deepEqual(d.routes, []);
  assert.equal(d.summary.fillDeltaCmSum, 0);
  assert.ok(d.classes.every((x) => x === CHANGE.terrain));
});

test('new/lost coverage is retained in the exported raster and excluded from paired sums', () => {
  const a = saddleTerrain(),
    b = saddleTerrain();
  a.elevation[1] = NODATA;
  b.elevation[2] = NODATA;
  a.elevation[7] = NODATA;
  b.elevation[7] = NODATA;
  const d = changed(a, b);
  assert.deepEqual(
    [d.classes[1], d.classes[2], d.classes[7]],
    [CHANGE.gained, CHANGE.lost, CHANGE.missing]
  );
  assert.equal(d.summary.paired + d.summary.gained + d.summary.lost + d.summary.missingBoth, 77);
  assert.equal(d.summary.groundDeltaCmSum, 0);
  const decoded = parseASCII(classificationASCII(b, d.classes));
  assert.deepEqual(
    [decoded.elevation[1], decoded.elevation[2], decoded.elevation[7]],
    [400, 500, NODATA]
  );
});

test('spatial alignment and typed array shape are checked', () => {
  const a = saddleTerrain(),
    baseline = snapshot(a),
    s = solve(a);
  for (const field of ['rows', 'cols', 'cellSize', 'xllCorner', 'yllCorner']) {
    assert.throws(() => compareTerrain(baseline, { ...a, [field]: a[field] + 1 }, s), /identical/);
  }
  assert.throws(() => compareTerrain(baseline, a, { ...s, labels: new Int32Array(1) }), /plane/);
});

test('CLI exports both raster footprint and exact terminal transfers', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'basinsketch-contrast-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const a = join(folder, 'west.asc'),
    b = join(folder, 'east.asc');
  await writeFile(a, writeASCII(saddleTerrain()));
  await writeFile(b, writeASCII(saddleTerrain(true)));
  assert.equal(JSON.parse(await runContrast([a, b])).summary.changedOutlet, 25);
  assert.match(await runContrast([a, b, '--format', 'transfers']), /0,3,10,3,25/);
  assert.match(await runContrast([a, b, '--format', 'classes']), /NODATA_value 255/);
  assert.match(await runContrast(['--help']), /BEFORE.asc/);
});
