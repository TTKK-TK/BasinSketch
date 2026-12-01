import { readFile, stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import {readRasterBytes} from '../web/raster.mjs';
import { createKernel } from '../web/kernel.mjs';
import { compareTerrain, terrainSnapshot, transferCSV, classificationASCII } from '../web/change.mjs';

const help = 'Usage: node tools/contrast.mjs BEFORE.asc|tif AFTER.asc|tif [--format json|transfers|classes]\n';

export async function runContrast(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { format: { type: 'string', default: 'json' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) return help;
  if (positionals.length !== 2 || !['json', 'transfers', 'classes'].includes(values.format))
    throw Error(help.trim());
  async function readGrid(path) {
    const info = await stat(path);
    if (!info.isFile() || info.size > 96 * 1024 * 1024)
      throw RangeError('Expected a regular raster file of at most 96 MiB.');
    return readRasterBytes(await readFile(path));
  }
  const solve = await createKernel(await readFile(new URL('../web/basin.wasm', import.meta.url)));
  const before = await readGrid(positionals[0]),
    baseline = terrainSnapshot(before, solve(before));
  const after = await readGrid(positionals[1]),
    change = compareTerrain(baseline, after, solve(after));
  if (values.format === 'transfers') return transferCSV(change.routes, after.cols);
  if (values.format === 'classes') return classificationASCII(after, change.classes);
  return (
    JSON.stringify(
      {
        cols: after.cols,
        rows: after.rows,
        cellSize: after.cellSize,
        convention:
          'zero-based row-major outlet indices; differences are after minus before on common valid cells',
        summary: change.summary,
        transfers: change.routes,
      },
      null,
      2
    ) + '\n'
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(await runContrast(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
