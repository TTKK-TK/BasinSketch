import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { makeTerrain, MAX_ELEVATION_CM, NODATA, parseASCII, writeASCII } from '../web/grid.mjs';

function asc(cells, { cols, rows = 1, origin = 'xllcorner 0\nyllcorner 0', cellSize = '25', missing } = {}) {
  return `ncols ${cols ?? cells.length}\nnrows ${rows}\n${origin}\ncellsize ${cellSize}\n` +
    (missing === undefined ? '' : `NODATA_value ${missing}\n`) + cells.join(' ');
}

test('case, BOM, blanks and wrapped data preserve northern row order and paired center origins', () => {
  const source = '\uFEFF NroWs 2\n\nNCols 3\nYLLcenter 205\r\nxllCENTER 105\nCELLSIZE 10\n NODATA_value -5.e1\n' +
    '1.25\n-50.0 3\n4 5 6\n';
  const g = parseASCII(source);
  assert.deepEqual(Array.from(g.elevation), [125, NODATA, 300, 400, 500, 600]);
  assert.deepEqual([g.cols, g.rows, g.xll, g.yll, g.xllCorner, g.yllCorner], [3, 2, 105, 205, 100, 200]);
  assert.equal(g.xOrigin, 'center'); assert.equal(g.yOrigin, 'center');
  const text = writeASCII(g);
  assert.ok(text.includes('xllcenter 105\nyllcenter 205'));
  assert.deepEqual(parseASCII(text), g);
});

test('decimal half-centimetre ties round away from zero without binary floating errors', () => {
  const g = parseASCII(asc(['1.005', '-1.005', '+5E-3', '-.005', '0.004999999999999999',
    '-.004999999999999999', '+1.23E2', '-9999', '1e-900']));
  assert.deepEqual(Array.from(g.elevation), [101, -101, 1, -1, 0, 0, 12300, NODATA, 0]);
  const edge = parseASCII(asc(['10000000', '-10000000', '9999999.995', '-9999999.995']));
  assert.deepEqual(Array.from(edge.elevation), [MAX_ELEVATION_CM, -MAX_ELEVATION_CM, MAX_ELEVATION_CM, -MAX_ELEVATION_CM]);
  for (const n of ['10000000.005', '-10000000.005', '1e+200', 'Infinity', 'NaN', '2,5', '0x10']) {
    assert.throws(() => parseASCII(asc([n])), /Invalid cell at row 1, column 1/);
  }
});

test('NoData matches the original decimal value before rounding; a colliding export marker is replaced', () => {
  const g = parseASCII(asc(['-9.999e3', '-9999.000000000000000001', '-9999.01'], { missing: '-9999' }));
  assert.deepEqual(Array.from(g.elevation), [NODATA, -999900, -999901]);
  const text = writeASCII(g);
  assert.match(text, /NODATA_value -10000001\n/);
  assert.deepEqual(parseASCII(text).elevation, g.elevation);
  // Unusual floating sentinels outside the physical range are accepted as markers.
  const extreme = parseASCII(asc(['-3.402823e38', '0'], { missing: '-3.4028230E+38' }));
  assert.deepEqual(Array.from(extreme.elevation), [NODATA, 0]);
  assert.deepEqual(parseASCII(writeASCII(extreme)), extreme);
});

test('header integrity, geometric precision and bounded allocation fail before an invalid grid is accepted', () => {
  const good = asc(['1']);
  for (const source of [
    good.replace('ncols 1', 'ncols 0'), good.replace('ncols 1', 'ncols 2.5'),
    good.replace('nrows 1', 'nrows 2049'), good.replace('ncols 1\nnrows 1', 'ncols 2048\nnrows 2048'),
    good.replace('xllcorner', 'xllcenter'), good.replace('yllcorner 0', 'yllcorner 0\nyllcenter 0'),
    good.replace('cellsize 25', 'cellsize 25\nCELLSIZE 20'), good.replace('cellsize 25', ''),
    good.replace('cellsize 25', 'cellsize -1'), good.replace('cellsize 25', 'cellsize 0'),
    good.replace('cellsize 25', 'cellsize 1e200'), good.replace('xllcorner 0', 'xllcorner 1e100'),
    good.replace('cellsize 25', 'cellsize 1e-200'), good.replace('xllcorner 0', 'xllcorner 1e999'),
    asc(['0', '1'], { cols: 1 }), asc(['0'], { cols: 2 }),
    asc(['0'], { missing: 'nan' }), asc(['2e999999999999999999999']),
  ]) {
    assert.throws(() => parseASCII(source), undefined, source);
  }
  const parsed = parseASCII(good);
  assert.throws(() => writeASCII({ ...parsed, elevation: [MAX_ELEVATION_CM + 1] }), /elevation/);
  assert.throws(() => writeASCII({ ...parsed, elevation: [1.5] }), /elevation/);
  assert.throws(() => writeASCII({ ...parsed, elevation: [] }), /length/);
});

test('editing valid pixels and the mask keeps integer values and georeferencing in a text round-trip', () => {
  const g = parseASCII(asc(['-9999', '3', '4.071', '-5.05'], { cols: 2, rows: 2, origin: 'xllcorner -200\nyllcorner 11' }));
  g.elevation[0] = -17; g.elevation[2] = NODATA; g.elevation[3] += 101;
  const restored = parseASCII(writeASCII(g));
  assert.deepEqual(restored.elevation, Int32Array.of(-17, 300, NODATA, -404));
  assert.deepEqual([restored.xll, restored.yll, restored.cellSize], [-200, 11, 25]);
  const empty = parseASCII(asc(['-9999']));
  assert.deepEqual(parseASCII(writeASCII(empty)).elevation, Int32Array.of(NODATA));
});

test('the original terrain has a descending connected channel, a saddle and a genuinely enclosed low region', () => {
  const grid = makeTerrain();
  const at = (c, r) => grid.elevation[r * grid.cols + c];
  let col = grid.landmarks.headwater.col, previous = at(col, 0);
  for (let r = 1; r < grid.rows; r++) {
    const adjacent = [col - 1, col, col + 1].filter(c => c >= 0 && c < grid.cols);
    col = adjacent.reduce((best, c) => at(c, r) < at(best, r) ? c : best);
    assert.ok(at(col, r) < previous, 'Default thalweg must descend into the next connected row');
    previous = at(col, r);
  }
  assert.equal(col, grid.landmarks.outlet.col);
  const { col: x, row: y } = grid.landmarks.saddle;
  assert.ok(at(x-4,y) > at(x,y) && at(x+4,y) > at(x,y), 'Both east/west shoulders are above the pass');
  assert.ok(at(x,y-3) < at(x,y) && at(x,y+3) < at(x,y), 'Both north/south flanks descend');
  const start = grid.landmarks.depression.row * grid.cols + grid.landmarks.depression.col;
  const cutoff = grid.elevation[start] + 1500; // 15 m above the floor.
  const visited = new Set([start]), stack = [start];
  while (stack.length) {
    const i = stack.pop(), c = i % grid.cols, r = Math.floor(i / grid.cols);
    assert.ok(r > 0 && r < grid.rows-1 && c > 0 && c < grid.cols-1, 'Low water escaped to a boundary');
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const n = (r+dy)*grid.cols + c+dx;
      if (!visited.has(n) && grid.elevation[n] <= cutoff) { visited.add(n); stack.push(n); }
    }
  }
  assert.ok(visited.size > 15, 'The depression must cover multiple cells');
  const valley = makeTerrain({ preset: 'valley' });
  assert.ok(valley.elevation[start] > grid.elevation[start] + 3000);
});

test('the checked-in demo is regenerated byte-for-byte; the CLI supports independent preset output', async () => {
  const fixture = await readFile(new URL('../examples/demo.asc', import.meta.url), 'utf8');
  assert.equal(writeASCII(makeTerrain()), fixture);
  assert.notDeepEqual(makeTerrain({ seed: 1 }).elevation, makeTerrain({ seed: 2 }).elevation);
  assert.throws(() => makeTerrain({ seed: -1 }));
  assert.throws(() => makeTerrain({ preset: 'unknown' }));
  const cli = fileURLToPath(new URL('../tools/generate-demo.mjs', import.meta.url));
  const res = spawnSync(process.execPath, [cli, '--cols', '30', '--rows', '18', '--preset', 'valley', '--seed', '17', '--stdout'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, writeASCII(makeTerrain({ cols: 30, rows: 18, preset: 'valley', seed: 17 })));
  const bad = spawnSync(process.execPath, [cli, '--seed=-1', '--stdout'], { encoding: 'utf8' });
  assert.equal(bad.status, 1); assert.equal(bad.stdout, ''); assert.match(bad.stderr, /seed/);
});
