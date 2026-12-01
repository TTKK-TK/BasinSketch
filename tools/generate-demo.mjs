#!/usr/bin/env node
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { makeTerrain, writeASCII } from '../web/grid.mjs';

const usage = `Usage: node tools/generate-demo.mjs [--seed 2026] [--cols 110] [--rows 78]
                 [--preset basin|valley] [--output terrain.asc | --stdout]

The default destination is examples/demo.asc. An explicit output file is
replaced after the complete grid has been generated. No external data is used.
`;
const number = (text, name) => {
  if (!/^\d+$/u.test(text) || !Number.isSafeInteger(Number(text))) throw new Error(`--${name} must be an integer.`);
  return Number(text);
};

try {
  const { values } = parseArgs({ options: {
    seed: { type: 'string', default: '2026' }, cols: { type: 'string', default: '110' },
    rows: { type: 'string', default: '78' }, preset: { type: 'string', default: 'basin' },
    output: { type: 'string' }, stdout: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  } });
  if (values.help) process.stdout.write(usage);
  else {
    if (values.stdout && values.output) throw new Error('Choose either --stdout or --output.');
    const grid = makeTerrain({ cols: number(values.cols, 'cols'), rows: number(values.rows, 'rows'),
      seed: number(values.seed, 'seed'), preset: values.preset });
    const text = writeASCII(grid);
    if (values.stdout) process.stdout.write(text);
    else {
      const output = values.output ? resolve(values.output) : fileURLToPath(new URL('../examples/demo.asc', import.meta.url));
      const staging = await mkdtemp(join(dirname(output), '.basinsketch-demo-'));
      try {
        const file = join(staging, 'terrain.asc');
        await writeFile(file, text, 'utf8');
        await rename(file, output);
      } finally { await rm(staging, { recursive: true, force: true }); }
      console.log(`${basename(output)}: ${grid.cols} × ${grid.rows}, ${grid.cellSize} m cells, seed ${grid.seed}, preset ${grid.preset}`);
    }
  }
} catch (error) {
  process.stderr.write('basinsketch: ' + error.message + '\n');
  process.exitCode = 1;
}
