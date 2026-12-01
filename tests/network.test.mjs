import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseASCII, NODATA } from '../web/grid.mjs';
import { createKernel } from '../web/kernel.mjs';
import { SOURCE, JUNCTION, OUTLET, extractNetwork, networkWKT, networkCSV, networkWKTChunks,
  networkCSVChunks, longitudinalProfile, profileCSV, profileCSVChunks, profileDisplayIndices } from '../web/network.mjs';

function forked(omitHead = false) {
  const cols = 9, rows = 8, n = cols * rows, at = (x, y) => y * cols + x;
  const elevation = Int32Array.from({ length: n }, (_, i) => (rows - 1 - Math.floor(i / cols)) * 100);
  const grid = { cols, rows, cellSize: 2, xllCorner: 100, yllCorner: 200, elevation };
  const receiver = new Int32Array(n).fill(-1);
  for (const x of [1, 3, 5, 7]) {
    if (omitHead && x === 7) continue;
    receiver[at(x, 1)] = at(x, 2);
    receiver[at(x, 2)] = at(x < 4 ? 2 : 6, 3);
  }
  receiver[at(2, 3)] = at(3, 4); receiver[at(6, 3)] = at(5, 4);
  receiver[at(3, 4)] = receiver[at(5, 4)] = at(4, 5);
  receiver[at(4, 5)] = at(4, 6); receiver[at(4, 6)] = at(4, 7);
  const accumulation = new Int32Array(n), labels = new Int32Array(n);
  // Independent per-source walks construct the upstream counts.
  for (let i = 0; i < n; i++) {
    let j = i;
    for (;;) {
      accumulation[j]++;
      if (receiver[j] === -1) break;
      j = receiver[j];
    }
    labels[i] = j;
  }
  const filled = elevation.slice(), depth = new Int32Array(n);
  elevation[at(2, 3)] -= 150; depth[at(2, 3)] = 150;
  elevation[0] = filled[0] = depth[0] = NODATA;
  labels[0] = receiver[0] = -2; accumulation[0] = 0;
  return { grid, a: { receiver, accumulation, labels, filled, depth }, at };
}

function edgesOnce(net, analysis) {
  const expected = new Set();
  for (let i = 0; i < net.order.length; i++) if (net.order[i] && analysis.receiver[i] >= 0) expected.add(i + ':' + analysis.receiver[i]);
  const actual = new Set(); let count = 0;
  const { vertices, offsets } = net.segments;
  for (let s = 0; s < net.segmentCount; s++) {
    assert.ok(offsets[s + 1] >= offsets[s] + 2);
    assert.ok(net.nodeFlags[vertices[offsets[s]]] && net.nodeFlags[vertices[offsets[s + 1] - 1]]);
    for (let k = offsets[s] + 1; k < offsets[s + 1]; k++) {
      const src = vertices[k - 1], dst = vertices[k];
      actual.add(src + ':' + dst); count++;
      if (k < offsets[s + 1] - 1) assert.equal(net.nodeFlags[dst], 0);
    }
  }
  assert.deepEqual(actual, expected); assert.equal(count, actual.size);
  assert.equal(net.edgeCount, count); assert.equal(vertices.length, count + net.segmentCount);
}

test('four first-order tributaries form two second-order reaches and one third-order trunk', () => {
  const { grid, a, at } = forked();
  const net = extractNetwork(grid, a, 2);
  assert.deepEqual([net.activeCells, net.edgeCount, net.sourceCount, net.junctionCount, net.outletCount,
    net.isolatedCount, net.segmentCount, net.maxOrder, net.contributingCells], [11, 10, 4, 3, 1, 0, 7, 3, 15]);
  assert.equal(net.nodeFlags[at(1, 2)], SOURCE);
  assert.equal(net.nodeFlags[at(4, 5)], JUNCTION);
  assert.equal(net.nodeFlags[at(4, 7)], OUTLET);
  assert.equal(net.order[0], 0);
  assert.deepEqual(Array.from(net.segments.order), [1, 1, 1, 1, 2, 2, 3]);
  assert.deepEqual(Array.from(net.segments.startUpstreamCells), [2, 2, 2, 2, 5, 5, 13]);
  assert.deepEqual(Array.from(net.segments.endUpstreamCells), [5, 5, 5, 5, 13, 13, 15]);
  assert.ok(Math.abs(net.totalLength - (8 * Math.SQRT2 + 2) * grid.cellSize) < 1e-10);
  assert.ok(Math.abs(net.segments.length.reduce((s, l) => s + l, 0) - net.totalLength) < 1e-10);
  edgesOnce(net, a);
  const missing = forked(true);
  assert.equal(extractNetwork(missing.grid, missing.a, 2).order[at(4, 7)], 2, '2 + 1 retains order 2');
});

test('raising the threshold redefines heads, retains isolated outlets, and can yield an empty network', () => {
  const { grid, a, at } = forked();
  const short = extractNetwork(grid, a, 6);
  assert.deepEqual([short.activeCells, short.sourceCount, short.junctionCount, short.segmentCount, short.maxOrder], [5, 2, 1, 3, 2]);
  edgesOnce(short, a);
  const lone = extractNetwork(grid, a, 15);
  assert.deepEqual([lone.activeCells, lone.isolatedCount, lone.segmentCount, lone.maxOrder, lone.contributingCells], [1, 1, 0, 1, 15]);
  assert.equal(lone.nodeFlags[at(4, 7)], SOURCE | OUTLET);
  assert.equal(networkWKT(grid, lone), 'MULTILINESTRING EMPTY');
  assert.equal(networkCSV(grid, lone).trim().split(/\r?\n/).length, 1);
  const empty = extractNetwork(grid, a, 1000);
  assert.equal(empty.activeCells, 0); assert.equal(empty.maxOrder, 0); assert.equal(empty.contributingCells, 0);
});

test('line exports use native cell centres and quoted WKT, retaining each edge exactly once', () => {
  const { grid, a, at } = forked();
  const net = extractNetwork(grid, a, 2);
  const csv = networkCSV(grid, net), wkt = networkWKT(grid, net);
  // North-west row (y=2) -> cell centres at y=211; row y=3 -> 209.
  assert.ok(wkt.startsWith('MULTILINESTRING ((103 211,105 209),'));
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 8);
  assert.ok(lines[1].startsWith('1,1,' + at(1, 2) + ',' + at(2, 3) + ',' + at(4, 7) + ',1,'));
  assert.ok(lines[1].endsWith(',2,5,"LINESTRING (103 211,105 209)"'));
  assert.equal([...networkWKTChunks(grid, net)].join(''), wkt);
  assert.equal([...networkCSVChunks(grid, net)].join(''), csv);
  assert.throws(() => networkWKT({ ...grid, xllCorner: 101 }, net), /extent/);
  assert.throws(() => networkCSV(grid, { ...net, segments: { ...net.segments, length: ['not numeric'] } }), /column/);
});

test('exact longitudinal profile retains diagonal distances, depression depth and every cell in CSV', () => {
  const { grid, a, at } = forked();
  const p = longitudinalProfile(grid, a, at(1, 1));
  assert.deepEqual([...p.indices], [at(1, 1), at(1, 2), at(2, 3), at(3, 4), at(4, 5), at(4, 6), at(4, 7)]);
  assert.equal(p.endIndex, at(4, 7)); assert.equal(p.distance[0], 0);
  assert.ok(Math.abs(p.length - grid.cellSize * (3 + 3 * Math.SQRT2)) < 1e-10);
  assert.deepEqual([...p.fillDepthCM], [0, 0, 150, 0, 0, 0, 0]);
  assert.deepEqual([...p.upstreamCells], [1, 2, 5, 6, 13, 14, 15]);
  assert.equal(p.elevationCM[2], 250); assert.equal(p.filledCM[2], 400);
  assert.deepEqual([...profileDisplayIndices(p, 2)], [0, 6]);
  const sample = [...profileDisplayIndices(p, 4)];
  assert.equal(sample[0], 0); assert.equal(sample.at(-1), 6); assert.ok(sample.length <= 4);
  const csv = profileCSV(grid, p);
  assert.equal(csv.trim().split('\r\n').length, 8);
  assert.equal([...profileCSVChunks(grid, p)].join(''), csv);
  const atOutlet = longitudinalProfile(grid, a, at(4, 7));
  assert.equal(atOutlet.length, 0); assert.deepEqual([...atOutlet.indices], [at(4, 7)]);
});

test('invalid masks, cyclic/incorrect receivers, counts, thresholds and profiles are rejected', () => {
  for (const mutate of [
    ({ a }) => { a.receiver[0] = -1; },
    ({ a, at }) => { a.receiver[at(1, 2)] = 0; },
    ({ a, at }) => { a.receiver[at(1, 2)] = at(8, 7); },
    ({ a, at }) => { a.receiver[at(1, 2)] = at(1, 1); },
    ({ a, at }) => { a.accumulation[at(4, 7)]++; },
    ({ a, at }) => { a.labels[at(4, 7)] = at(0, 7); },
  ]) {
    const data = forked(); mutate(data);
    assert.throws(() => extractNetwork(data.grid, data.a, 2));
  }
  const { grid, a, at } = forked();
  for (const t of [0, -1, 1.5, NaN]) assert.throws(() => extractNetwork(grid, a, t), RangeError);
  assert.throws(() => longitudinalProfile(grid, a, 0), RangeError);
  a.depth[at(2, 3)]++;
  assert.throws(() => longitudinalProfile(grid, a, at(1, 1)), /Inconsistent/);
});

test('the actual demo network agrees with an independent upstream-tree order recurrence', async () => {
  const grid = parseASCII(await readFile(new URL('../examples/demo.asc', import.meta.url), 'utf8'));
  const kernel = await createKernel(await readFile(new URL('../web/basin.wasm', import.meta.url)));
  const a = kernel(grid), threshold = 60, net = extractNetwork(grid, a, threshold);
  const n = grid.cols * grid.rows;
  const incoming = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) if (a.accumulation[i] >= threshold && a.receiver[i] >= 0) incoming[a.receiver[i]].push(i);
  // Independent ascending-accumulation order, distinct from the queue walk.
  const byArea = Array.from({ length: n }, (_, i) => i).filter(i => a.accumulation[i] >= threshold).sort((a0, b) => a.accumulation[a0] - a.accumulation[b]);
  const ranks = new Uint8Array(n);
  let area = 0;
  for (const i of byArea) {
    const sorted = incoming[i].map(src => ranks[src]).sort((a0, b) => b - a0);
    ranks[i] = !sorted.length ? 1 : sorted[0] + Number(sorted.length > 1 && sorted[0] === sorted[1]);
    if (a.receiver[i] === -1) area += a.accumulation[i];
  }
  assert.ok(net.segmentCount > 0 && net.maxOrder >= 2);
  assert.deepEqual(ranks, net.order); assert.equal(net.contributingCells, area);
  edgesOnce(net, a);
});

test('one-megacell grid uses compact typed output and covers every row-directed edge', () => {
  const cols = 1024, rows = 1024, n = cols * rows;
  const grid = { cols, rows, cellSize: 1, xllCorner: 0, yllCorner: 0, elevation: new Int32Array(n) };
  const receiver = new Int32Array(n), accumulation = new Int32Array(n), labels = new Int32Array(n);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    if (r === 0 || r === rows - 1 || c === 0) { receiver[i] = -1; accumulation[i] = 1; labels[i] = i; }
    else { receiver[i] = c < cols - 1 ? i + 1 : -1; accumulation[i] = c; labels[i] = r * cols + cols - 1; }
  }
  const a = { receiver, accumulation, labels };
  const net = extractNetwork(grid, a, 1);
  assert.equal(net.activeCells, n); assert.equal(net.contributingCells, n); assert.equal(net.segmentCount, rows - 2);
  assert.equal(net.edgeCount, (rows - 2) * (cols - 2)); assert.equal(net.maxOrder, 1);
  assert.equal(net.totalLength, net.edgeCount);
  assert.ok(net.segments.vertices instanceof Uint32Array);
  assert.equal(net.segments.vertices.length, net.edgeCount + net.segmentCount);
});

test('a million-cell winding profile is exact, iterative and display-sampled without truncating the export source', () => {
  const cols = 1024, rows = 1024, n = cols * rows, elevation = new Int32Array(n);
  const grid = { cols, rows, cellSize: 1, xllCorner: 0, yllCorner: 0, elevation };
  const receiver = new Int32Array(n), accumulation = new Int32Array(n), labels = new Int32Array(n);
  function cellAt(k) {
    const r = Math.floor(k / cols), c = k % cols;
    return r * cols + (r % 2 ? cols - 1 - c : c);
  }
  labels.fill(cellAt(n - 1));
  for (let k = 0; k < n; k++) {
    const i = cellAt(k); receiver[i] = k === n - 1 ? -1 : cellAt(k + 1); accumulation[i] = k + 1;
  }
  const p = longitudinalProfile(grid, { filled: elevation, depth: elevation, receiver, accumulation, labels }, 0);
  assert.equal(p.indices.length, n); assert.equal(p.length, n - 1); assert.equal(p.endIndex, cellAt(n - 1));
  const display = profileDisplayIndices(p, 128);
  assert.equal(display[0], 0); assert.equal(display.at(-1), n - 1); assert.ok(display.length <= 128);
  assert.ok(profileCSVChunks(grid, p).next().value.length <= 65536);
});
