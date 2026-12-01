import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createKernel, summarize } from '../web/kernel.mjs';
import { NODATA, parseASCII } from '../web/grid.mjs';
import {
  inventoryDepressions,
  depressionInfo,
  storageCurve,
  stageAt,
  spillPath,
  inventoryCSV,
  curveCSV,
  metresToStageCm,
} from '../web/storage.mjs';
import { run } from '../tools/basin.mjs';

const analyze = await createKernel(await readFile(new URL('../web/basin.wasm', import.meta.url)));
const grid = (rows, size = 1) => ({
  rows: rows.length,
  cols: rows[0].length,
  elevation: Int32Array.from(rows.flat()),
  cellSize: size,
  xllCorner: 0,
  yllCorner: 0,
});
const model = (g) => {
  const a = analyze(g);
  return [a, inventoryDepressions(g, a)];
};
const d = 500;

test('hand-surveyed 2×2 bowl, duplicate floors, exact area jumps and integrated storage', () => {
  const g = grid(
    [
      [d, d, d, d],
      [d, 0, 100, d],
      [d, 100, 300, d],
      [d, d, d, d],
    ],
    2,
  );
  const [a, b] = model(g),
    info = depressionInfo(b, 1),
    c = storageCurve(g, b, 1);
  assert.deepEqual(
    [
      b.count,
      info.floorCm,
      info.spillCm,
      info.cells,
      info.area,
      info.maxDepthCm,
      info.depthCmCells,
      info.capacity,
    ],
    [1, 0, 500, 4, 16, 500, 1500, 60],
  );
  assert.deepEqual([...c.levels], [0, 100, 300, 500]);
  assert.deepEqual([...c.wet], [0, 1, 3, 4]);
  assert.deepEqual([...c.rightWet], [1, 3, 4, 4]);
  assert.deepEqual([...c.volumes], [0, 100, 700, 1500]);
  assert.deepEqual(
    [0, 100, 200, 300, 400, 500].map((z) => [stageAt(c, z).wetArea, stageAt(c, z).storage]),
    [
      [0, 0],
      [4, 4],
      [12, 16],
      [12, 28],
      [16, 44],
      [16, 60],
    ],
  );
  assert.equal(stageAt(c, 100.5).depthCmCells, 101.5);
  assert.equal(metresToStageCm(1.15), 115);
  assert.throws(() => stageAt(c, 501), /interval/);
  assert.throws(() => depressionInfo(b, 0), /ID/);
  const route = spillPath(b, a.receiver, 1);
  assert.equal(route[0], info.floorCell);
  assert.equal(route.at(-1), info.spillCell);
  assert.equal(a.depth[route.at(-1)], 0);
  for (let i = 1; i < route.length; i++) assert.equal(a.receiver[route[i - 1]], route[i]);
  assert.ok(info.rimContacts >= info.routedExits);
  assert.match([...curveCSV(c)].join(''), /1,5,4,16,,1500,60/);
});

test('diagonal bottom cells form one depression; equal-height dry divides keep separate bowls', () => {
  const g = grid([
    [d, d, d, d, d, d, d],
    [d, 20, d, d, d, 10, d],
    [d, d, 10, d, d, d, d],
    [d, d, d, d, d, d, d],
  ]);
  const [, b] = model(g);
  assert.equal(b.count, 2);
  assert.equal(b.marks[8], b.marks[16]);
  assert.notEqual(b.marks[12], b.marks[8]);
  assert.equal(b.wetCount, 3);
  assert.equal(depressionInfo(b, 1).floorCell, 16);
});

test('all potential rim contacts and distinct used first exits are counted independently on a flat rim', () => {
  const g = grid([
    [d, d, d, d, d],
    [d, 20, 20, 20, d],
    [d, 20, 20, 20, d],
    [d, 20, 20, 20, d],
    [d, d, d, d, d],
  ]);
  const [a, b] = model(g),
    info = depressionInfo(b, 1);
  const exits = new Set([...b.members].map((i) => a.receiver[i]).filter((i) => a.depth[i] === 0));
  assert.equal(info.rimContacts, 16);
  assert.equal(info.routedExits, exits.size);
  assert.ok(exits.size > 1);
  assert.equal(info.floorCell, 6);
  assert.ok(exits.has(info.spillCell));
});

test('NoData edges drain, missing/open-only grids produce a header-only inventory', () => {
  for (const g of [
    grid([[NODATA]]),
    grid([[2]]),
    grid([
      [d, d, d],
      [d, 0, NODATA],
      [d, d, d],
    ]),
    grid([
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ]),
  ]) {
    const [, b] = model(g);
    assert.equal(b.count, 0);
    assert.equal(b.capacity, 0);
    assert.equal([...inventoryCSV(g, b)].length, 1);
  }
});

test('seeded terrain matches an independent positive-mask connectivity search and direct volume oracle', () => {
  let seed = 10287;
  const rnd = (n) => Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296) * n);
  for (let trial = 0; trial < 60; trial++) {
    const g = grid(
      Array.from({ length: 12 }, () => Array.from({ length: 13 }, () => rnd(8) * 15 - 45)),
      1.5,
    );
    const [a, b] = model(g),
      remaining = new Set([...a.depth.keys()].filter((i) => a.depth[i] > 0));
    let found = 0,
      total = 0;
    while (remaining.size) {
      const [first] = remaining,
        cells = [first];
      remaining.delete(first);
      for (let p = 0; p < cells.length; p++)
        for (const j of [...remaining]) {
          if (
            Math.abs((j % g.cols) - (cells[p] % g.cols)) <= 1 &&
            Math.abs(Math.floor(j / g.cols) - Math.floor(cells[p] / g.cols)) <= 1
          ) {
            remaining.delete(j);
            cells.push(j);
          }
        }
      const id = b.marks[first],
        c = storageCurve(g, b, id),
        info = depressionInfo(b, id);
      found++;
      assert.equal(cells.length, info.cells);
      assert.ok(cells.every((i) => b.marks[i] === id));
      for (const portion of [0, 0.1, 0.42, 1]) {
        const h = info.floorCm + portion * (info.spillCm - info.floorCm),
          expected = cells.reduce((s, i) => s + Math.max(0, h - g.elevation[i]), 0);
        assert.ok(Math.abs(stageAt(c, h).depthCmCells - expected) < 1e-8);
      }
      total += info.depthCmCells;
    }
    assert.equal(found, b.count);
    assert.equal(total, b.totalDepthCmCells);
    assert.ok(Math.abs(b.capacity - summarize(g, a).fillVolumeMetresTimesGridUnitsSquared) < 1e-9);
  }
});

test('real demo capacity agrees with the C-kernel summary and CLI exposes the same inventory and endpoints', async () => {
  const url = new URL('../examples/demo.asc', import.meta.url),
    g = parseASCII(await readFile(url, 'utf8'));
  const [a, b] = model(g);
  assert.deepEqual([b.count, b.wetCount, b.capacity], [5, 415, 6992531.25]);
  assert.equal(b.capacity, summarize(g, a).fillVolumeMetresTimesGridUnitsSquared);
  assert.equal(
    await run(['examples/demo.asc', '--format', 'depressions-csv']),
    [...inventoryCSV(g, b)].join(''),
  );
  assert.equal(
    await run(['examples/demo.asc', '--format', 'storage-csv', '--depression', '5']),
    [...curveCSV(storageCurve(g, b, 5))].join(''),
  );
  const exact = JSON.parse(
    await run(['examples/demo.asc', '--format', 'stage-json', '--depression', '5', '--stage-m', '218.78']),
  );
  assert.equal(exact.storage, 6460243.75);
  assert.equal(exact.wetCells, 271);
  await assert.rejects(run(['examples/demo.asc', '--format', 'storage-csv']), /positive/);
  await assert.rejects(run(['examples/demo.asc', '--format', 'storage-csv', '--depression', '99']), /ID/);
});

test('million-cell basin keeps one component and answers ten thousand water-level queries', () => {
  const cols = 1024,
    rows = 1024,
    elevation = new Int32Array(cols * rows).fill(10000);
  for (let y = 1; y < rows - 1; y++)
    for (let x = 1; x < cols - 1; x++) elevation[y * cols + x] = ((x + y) % 33) - 2000;
  const g = { rows, cols, elevation, cellSize: 3, xllCorner: 0, yllCorner: 0 },
    [a, b] = model(g);
  assert.equal(b.count, 1);
  assert.equal(b.wetCount, 1022 ** 2);
  assert.equal(
    b.totalDepthCmCells,
    a.depth.reduce((s, v) => s + v, 0),
  );
  const c = storageCurve(g, b, 1);
  assert.equal(c.levels.length, 34);
  for (let i = 0; i < 10000; i++) assert.ok(stageAt(c, -2000 + 1.2 * i).fraction >= 0);
  assert.equal(stageAt(c, 10000).fraction, 1);
});

test('hundreds of thousands of isolated pits keep stable row-major IDs and exact total storage', () => {
  const cols = 1024,
    rows = 1024,
    elevation = new Int32Array(cols * rows).fill(500);
  for (let y = 1; y < rows - 1; y += 2) for (let x = 1; x < cols - 1; x += 2) elevation[y * cols + x] = 0;
  const g = { rows, cols, elevation, cellSize: 1, xllCorner: 0, yllCorner: 0 },
    [, b] = model(g);
  assert.equal(b.count, 511 ** 2);
  assert.equal(b.wetCount, b.count);
  assert.equal(b.capacity, 5 * b.count);
  const last = depressionInfo(b, b.count);
  assert.deepEqual(
    [last.cells, last.floorCell, last.rimContacts, last.routedExits],
    [1, 1021 * cols + 1021, 8, 1],
  );
});
