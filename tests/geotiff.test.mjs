import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { NODATA, parseASCII } from '../web/grid.mjs';
import { readGeoTIFF, writeGeoTIFF } from '../web/geotiff.mjs';
import { readRasterBytes } from '../web/raster.mjs';
import { cellCenter } from '../web/export.mjs';
import { createKernel, summarize } from '../web/kernel.mjs';
import { compareTerrain, terrainSnapshot } from '../web/change.mjs';

const kernel = await createKernel(await readFile(new URL('../web/basin.wasm', import.meta.url)));
const grid = () =>
  parseASCII(
    'ncols 2\nnrows 2\nxllcenter 105\nyllcenter 205\ncellsize 10\nNODATA_value -9999\n-8.53 1.25\n-9999 10000000',
  );
const key = (id, v) => ({ id, kind: 'short', value: [v] });
const projected = () => ({
  rasterType: 2,
  epsg: 32633,
  vertical: 5773,
  version: 1,
  keys: [
    key(1024, 1),
    key(1025, 2),
    key(3072, 32633),
    key(3076, 9001),
    key(4096, 5773),
    key(4099, 9001),
    { id: 3073, kind: 'ascii', value: 'Synthetic terrace|' },
  ],
});
function tags(bytes) {
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    ifd = d.getUint32(4, true),
    map = new Map();
  for (let i = 0; i < d.getUint16(ifd, true); i++)
    map.set(d.getUint16(ifd + 2 + i * 12, true), ifd + 2 + i * 12);
  return { d, map, ifd };
}
function mutate(bytes, fn) {
  const result = bytes.slice(),
    { d, map, ifd } = tags(result);
  fn(d, map, ifd, result);
  return result;
}
function compressed(bytes, raw) {
  const encoded = deflateSync(raw),
    { d, map } = tags(bytes),
    pixels = d.getUint32(map.get(273) + 8, true);
  const result = new Uint8Array(pixels + encoded.length);
  result.set(bytes.subarray(0, pixels));
  result.set(encoded, pixels);
  const f = tags(result).d;
  f.setUint16(map.get(259) + 8, 8, true);
  f.setUint32(map.get(279) + 8, encoded.length, true);
  return result;
}
test('centimetre range, NoData, local CRS and independent buffer offsets round-trip', async () => {
  const g = grid(),
    bytes = writeGeoTIFF(g),
    wrap = new Uint8Array(bytes.length + 12);
  wrap.set(bytes, 7);
  const out = await readRasterBytes(wrap.subarray(7, 7 + bytes.length));
  assert.deepEqual(out.elevation, g.elevation);
  assert.equal(out.geoTIFF.epsg, null);
  assert.equal(tags(bytes).map.has(34735), false, 'ASC conversion never invents a CRS or datum');
  assert.equal(out.geoTIFF.rasterType, 1, 'an ASC centre-origin header does not imply point sampling');
  assert.deepEqual(cellCenter(out, 0), { col: 0, row: 0, x: 105, y: 215 });
  assert.deepEqual(cellCenter(out, 3), { col: 1, row: 1, x: 115, y: 205 });
});
test('Point stays Point through edits and preserves supported horizontal and vertical GeoKeys', async () => {
  const g = { ...grid(), geoTIFF: projected() },
    a = kernel(g);
  const via = await readGeoTIFF(writeGeoTIFF(g));
  assert.equal(via.geoTIFF.rasterType, 2);
  assert.equal(via.geoTIFF.epsg, 32633);
  assert.deepEqual(cellCenter(via, 0), cellCenter(g, 0));
  for (const layer of ['original', 'filled', 'depth']) {
    const out = await readGeoTIFF(writeGeoTIFF(g, a, layer));
    assert.equal(out.geoTIFF.vertical, layer === 'depth' ? null : 5773);
    assert.equal(out.geoTIFF.keys.find((k) => k.id === 3073).value, 'Synthetic terrace|');
    assert.equal(out.elevation[2], NODATA);
  }
  for (const layer of ['basins', 'accumulation'])
    await assert.rejects(readGeoTIFF(writeGeoTIFF(g, a, layer)), /counts or outlet/);
  const different = { ...g, geoTIFF: { ...g.geoTIFF, epsg: 32733 } };
  assert.throws(() => compareTerrain(terrainSnapshot(g, a), different, a), /CRS/);
});
test('GDAL-produced tiled and predicted demonstration flows through the C kernel and binary stdin/stdout', async () => {
  const source = await readFile(new URL('../examples/terrace-utm.tif', import.meta.url)),
    g = await readGeoTIFF(source),
    a = kernel(g);
  const summary = summarize(g, a);
  assert.equal(summary.validCells, 764);
  assert.equal(summary.filledCells, 29);
  assert.equal(summary.maxFillMetres, 26);
  const index = 13 * 32 + 9;
  assert.equal(g.elevation[index], 12600);
  assert.equal(a.filled[index], 15200);
  assert.deepEqual(cellCenter(g, index), { col: 9, row: 13, x: 500095, y: 4600105 });
  const run = spawnSync(process.execPath, ['tools/basin.mjs', '-', '--format', 'filled-tif'], {
    cwd: new URL('../', import.meta.url),
    input: source,
    windowsHide: true,
  });
  assert.equal(run.status, 0, run.stderr.toString());
  assert.deepEqual((await readRasterBytes(run.stdout)).elevation, a.filled);
});
test('malformed IFDs, addresses, overlaps and unsupported TIFFs never return a partial raster', async () => {
  const bytes = writeGeoTIFF(grid());
  for (const corrupt of [
    bytes.subarray(0, 7),
    bytes.subarray(0, -1),
    mutate(bytes, (d) => d.setUint16(2, 43, true)),
    mutate(bytes, (d) => d.setUint32(4, 0xfffffffe, true)),
    mutate(bytes, (d, m, i) => d.setUint32(i + 2 + m.size * 12, 8, true)),
    mutate(bytes, (d, m) => d.setUint16(m.get(257), 256, true)),
    mutate(bytes, (d, m) => d.setUint32(m.get(256) + 8, 0xffffffff, true)),
    mutate(bytes, (d, m) => d.setUint32(m.get(33550) + 8, 8, true)),
    mutate(bytes, (d, m) => d.setUint32(m.get(273) + 8, 4, true)),
    mutate(bytes, (d, m) => d.setUint32(m.get(279) + 8, 4, true)),
    mutate(bytes, (d, m) => d.setUint16(m.get(277) + 8, 3, true)),
    mutate(bytes, (d, m) => d.setUint16(m.get(274) ?? m.get(262), 330, true)),
    mutate(bytes, (d, m) => d.setUint16(m.get(259) + 8, 5, true)),
    mutate(bytes, (d, m) => d.setFloat64(d.getUint32(m.get(33550) + 8, true) + 8, 9, true)),
  ])
    await assert.rejects(readGeoTIFF(corrupt));
  await assert.rejects(
    readGeoTIFF(compressed(bytes, new Uint8Array(1 << 20))),
    /Oversized|aborted|length/i,
  );
  await assert.rejects(readGeoTIFF(compressed(bytes, new Uint8Array(4))), /Truncated/);
});
test('affine matrix and nonzero tiepoint indices use top-left raster coordinates', async () => {
  const bytes = writeGeoTIFF(grid());
  const tied = mutate(bytes, (d, m) => {
    const p = d.getUint32(m.get(33922) + 8, true);
    d.setFloat64(p, 3, true);
    d.setFloat64(p + 8, 2, true);
    d.setFloat64(p + 24, 130, true);
    d.setFloat64(p + 32, 200, true);
  });
  assert.deepEqual(cellCenter(await readGeoTIFF(tied), 0), { col: 0, row: 0, x: 105, y: 215 });
  const output = new Uint8Array(bytes.length + 128);
  output.set(bytes);
  const { d, map } = tags(output),
    field = map.get(33550);
  d.setUint16(field, 34264, true);
  d.setUint32(field + 4, 16, true);
  d.setUint32(field + 8, bytes.length, true);
  d.setUint16(map.get(33922), 65001, true);
  const matrix = [10, 0, 0, 100, 0, -10, 0, 220, 0, 0, 1, 0, 0, 0, 0, 1];
  matrix.forEach((v, i) => d.setFloat64(bytes.length + i * 8, v, true));
  assert.deepEqual(cellCenter(await readGeoTIFF(output), 3), { col: 1, row: 1, x: 115, y: 205 });
  d.setFloat64(bytes.length + 8, 1, true);
  await assert.rejects(readGeoTIFF(output), /Rotated/);
});
test('invalid GeoKey offsets, conflicting datums and undeclared nonfinite samples are rejected', async () => {
  const bytes = writeGeoTIFF({ ...grid(), geoTIFF: projected() });
  for (const corrupt of [
    mutate(bytes, (d, m) => {
      const k = d.getUint32(m.get(34735) + 8, true);
      d.setUint16(k + 14, 2, true);
    }),
    mutate(bytes, (d, m) => {
      const k = d.getUint32(m.get(34735) + 8, true);
      d.setUint16(k + 8 + 2 * 8 + 6, 26933, true);
    }),
    mutate(bytes, (d, m) => d.setUint32(m.get(34737) + 8, 0xfffffff0, true)),
    mutate(bytes, (d, m) => d.setFloat64(d.getUint32(m.get(273) + 8, true), NaN, true)),
  ])
    await assert.rejects(readGeoTIFF(corrupt));
});
