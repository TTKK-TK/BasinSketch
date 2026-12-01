#!/usr/bin/env node
import { constants, createReadStream } from 'node:fs';
import { copyFile, link, mkdtemp, readFile, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { cellCenter, flowCSV, integerASCII } from '../web/export.mjs';
import { writeASCII } from '../web/grid.mjs';
import { readRasterBytes } from '../web/raster.mjs';
import { writeGeoTIFF } from '../web/geotiff.mjs';
import { createKernel, downstream, NODATA, summarize } from '../web/kernel.mjs';
import { extractNetwork, longitudinalProfile, networkCSVChunks, networkWKTChunks, profileCSVChunks } from '../web/network.mjs';
import { inventoryDepressions, inventoryCSV, storageCurve, curveCSV, stageAt, metresToStageCm } from '../web/storage.mjs';

const help = `Usage: node tools/basin.mjs <raster.asc|raster.tif|-> [--format FORMAT] [--cell col,row] [--stream-min CELLS]

  summary, json                 Terrain statistics; json accepts an optional --cell.
  filled, depth                 ASCII rasters in metres.
  accumulation, basins          ASCII rasters containing counts or outlet cell indices.
  original-tif, filled-tif, depth-tif, accumulation-tif, basins-tif
                                Binary GeoTIFF to stdout, or to a new file with --output PATH.
  path, profile                 Downstream CSV; requires --cell. Profile includes cumulative distance.
  network-wkt, network-csv      Stream reaches in source coordinates.
  network-json                  Stream-network counts and length.
  depressions-csv               All D8 positive-fill components and spill diagnostics.
  storage-csv                   Complete stage–storage curve; requires --depression ID.
  stage-json                    One modeled stage; requires --depression ID --stage-m ELEVATION.

Coordinates are zero-based; row 0 is north. --stream-min is a positive upstream-cell
threshold for network formats (default 1). Use "-" to read ASCII or GeoTIFF bytes from stdin.
All output goes to stdout. See docs/CLI.md for units and field definitions.
`;
const networkFormats = new Set(['network-wkt', 'network-csv', 'network-json']);
const storageFormats = new Set(['depressions-csv', 'storage-csv', 'stage-json']);
const tiffFormats = ['original-tif','filled-tif','depth-tif','accumulation-tif','basins-tif'];
const formats = new Set(['summary', 'json', 'filled', 'depth', 'accumulation', 'basins', 'path', 'profile', ...networkFormats, ...storageFormats,...tiffFormats]);
const maxInputBytes = 96 * 1024 * 1024;

async function readInput(path) {
  if (path !== '-') {
    const info = await stat(path);
    if (!info.isFile()) throw Error('Input must be a regular file or "-" for stdin.');
    if (info.size > maxInputBytes) throw RangeError('Raster exceeds 96 MiB.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of path === '-' ? process.stdin : createReadStream(path)) {
    size += chunk.length;
    if (size > maxInputBytes) throw RangeError('Raster exceeds 96 MiB.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function writeNewTiff(path, bytes) {
  const target = resolve(path);
  const temp = await mkdtemp(join(dirname(target), '.basinsketch-'));
  const stage = join(temp, 'grid.tif');
  try {
    await writeFile(stage, bytes, { flag: 'wx' });
    try {
      await link(stage, target);
    } catch (error) {
      if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes(error.code)) throw error;
      await copyFile(stage, target, constants.COPYFILE_EXCL);
    }
  } finally {
    try { await unlink(stage); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await rmdir(temp);
  }
}

function selectedCell(grid, text) {
  if (text === undefined) return null;
  const match = /^(\d+),(\d+)$/u.exec(text);
  if (!match) throw Error('--cell expects col,row.');
  const col = Number(match[1]), row = Number(match[2]);
  if (!Number.isSafeInteger(col) || !Number.isSafeInteger(row) || col >= grid.cols || row >= grid.rows) {
    throw RangeError('Cell outside raster.');
  }
  const i = row * grid.cols + col;
  if (grid.elevation[i] === NODATA) throw Error('Selected cell has no elevation.');
  return i;
}

function streamMinimum(value) {
  if (value === undefined) return 1;
  const n = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(n) || n < 1) throw RangeError('--stream-min expects a positive integer cell count.');
  return n;
}

/** Produce stdout chunks without retaining an entire large network/profile export. */
export async function* runChunks(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    format: { type: 'string', default: 'summary' }, cell: { type: 'string' },
    'stream-min': { type: 'string' }, help: { type: 'boolean', short: 'h' },
    depression: { type: 'string' }, 'stage-m': { type: 'string' }, output:{type:'string'},
  } });
  if (values.help) { yield help; return; }
  if (positionals.length !== 1) throw Error(help.trim());
  const format = values.format;
  if (!formats.has(format)) throw Error('Unknown format ' + format + '. Run --help for supported formats.');
  if(values.output!==undefined&&(!tiffFormats.includes(format)||!values.output.trim()))throw Error('--output requires a new path and a GeoTIFF format.');
  const selectsBowl = format === 'storage-csv' || format === 'stage-json';
  if (selectsBowl && !/^[1-9]\d*$/u.test(values.depression ?? '')) throw Error('Use --depression with a positive inventory ID.');
  if (!selectsBowl && values.depression !== undefined) throw Error('--depression is only used for storage-csv and stage-json.');
  if (storageFormats.has(format) && values.cell !== undefined) throw Error('Use inventory IDs instead of --cell for storage.');
  if (format === 'stage-json' && (!values['stage-m']?.trim() || !Number.isFinite(Number(values['stage-m'])))) throw Error('Use --stage-m with a finite water elevation in metres.');
  if (format !== 'stage-json' && values['stage-m'] !== undefined) throw Error('--stage-m is only used with stage-json.');
  if (values['stream-min'] !== undefined && !networkFormats.has(format)) {
    throw Error('--stream-min is only available for the network-wkt, network-csv and network-json formats.');
  }
  if ((format === 'path' || format === 'profile') && values.cell === undefined) throw Error(format + ' export requires --cell col,row.');
  if (networkFormats.has(format) && values.cell !== undefined) throw Error('Network formats cover the entire grid; omit --cell.');
  const minCells = streamMinimum(values['stream-min']);
  const grid = await readRasterBytes(await readInput(positionals[0]));
  const index = selectedCell(grid, values.cell);
  const analyze = await createKernel(await readFile(new URL('../web/basin.wasm', import.meta.url)));
  const a = analyze(grid);
  if (tiffFormats.includes(format)) {
    const bytes = writeGeoTIFF(grid, a, format.slice(0, -4));
    if (values.output) await writeNewTiff(values.output, bytes);
    else yield bytes;
    return;
  }
  if (storageFormats.has(format)) {
    const book = inventoryDepressions(grid, a);
    if (format === 'depressions-csv') yield* inventoryCSV(grid, book);
    else {
      const curve = storageCurve(grid, book, Number(values.depression));
      if (format === 'storage-csv') yield* curveCSV(curve);
      else yield JSON.stringify({depressionId:curve.id, ...stageAt(curve, metresToStageCm(Number(values['stage-m']))),
        volumeUnit:'m * horizontal_grid_unit^2', areaUnit:'horizontal_grid_unit^2'}, null, 2) + '\n';
    }
    return;
  }
  if (networkFormats.has(format)) {
    const net = extractNetwork(grid, a, minCells);
    if (format === 'network-wkt') { yield* networkWKTChunks(grid, net); yield '\n'; }
    else if (format === 'network-csv') yield* networkCSVChunks(grid, net);
    else {
      const { cols, rows, cellSize, activeCells, edgeCount, sourceCount, junctionCount, outletCount,
        isolatedCount, segmentCount, maxOrder, totalLength, contributingCells } = net;
      yield JSON.stringify({ cols, rows, cellSize, minCells, activeCells, edgeCount, sourceCount, junctionCount,
        outletCount, isolatedCount, segmentCount, maxOrder, totalLength, contributingCells }, null, 2) + '\n';
    }
    return;
  }
  if (format === 'profile') { yield* profileCSVChunks(grid, longitudinalProfile(grid, a, index)); return; }
  if (format === 'path') { yield flowCSV(grid, a, index); return; }
  if (format === 'filled') { yield writeASCII({ ...grid, elevation: a.filled }); return; }
  if (format === 'depth') { yield integerASCII(grid, a.depth, 100); return; }
  if (format === 'accumulation' || format === 'basins') {
    yield integerASCII(grid, format === 'basins' ? a.labels : a.accumulation); return;
  }
  const stats = summarize(grid, a);
  if (format === 'json') {
    const cell = index === null ? null : { ...cellCenter(grid, index), elevationM: grid.elevation[index] / 100,
      filledM: a.filled[index] / 100, depthM: a.depth[index] / 100, upstreamCells: a.accumulation[index],
      outlet: a.labels[index], pathLength: downstream(index, a.receiver).length };
    const ref=grid.geoTIFF?{georeference:{epsg:grid.geoTIFF.epsg,verticalEPSG:grid.geoTIFF.vertical,rasterType:grid.geoTIFF.rasterType===2?'Point':'Area',xllCorner:grid.xllCorner,yllCorner:grid.yllCorner}}:{};
    yield JSON.stringify({ cols: grid.cols, rows: grid.rows, cellSize: grid.cellSize,...ref, ...stats, cell }, null, 2) + '\n';
    return;
  }
  yield grid.cols + ' × ' + grid.rows + ' cells, ' + stats.validCells + ' valid\nOutlets: ' + stats.outlets +
    '\nFilled cells: ' + stats.filledCells + '\nMaximum fill: ' + stats.maxFillMetres + ' m\nLargest terminal basin: ' +
    stats.largestBasinCells + ' cells\n';
}

/** Existing string API. Use runChunks() or the CLI to avoid buffering a large result. */
export async function run(argv) {
  const parts = [];
  for await (const part of runChunks(argv)) parts.push(part);
  return parts[0] instanceof Uint8Array?Buffer.concat(parts):parts.join('');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await pipeline(Readable.from(runChunks(process.argv.slice(2))), process.stdout); }
  catch (error) {
    if (error.code !== 'EPIPE') { process.stderr.write('basinsketch: ' + error.message + '\n'); process.exitCode = 2; }
  }
}
