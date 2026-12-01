import { createKernel, summarize } from './kernel.mjs';
import { parseASCII } from './grid.mjs';
let engine;
self.onmessage = async ({ data }) => {
  try {
    engine ??= createKernel();
    const analyze = await engine;
    let grid = data.grid;
    if (data.file) {
      if (data.file.size > 96 * 1024 * 1024) throw RangeError('Raster text exceeds 96 MiB.');
      grid = parseASCII(await data.file.text());
    }
    const result = analyze(grid),
      summary = summarize(grid, result);
    const transfer = Object.values(result).map((value) => value.buffer);
    if (data.file) transfer.push(grid.elevation.buffer);
    self.postMessage(
      { id: data.id, ok: true, result, summary, grid: data.file ? grid : null },
      transfer
    );
  } catch (error) {
    self.postMessage({ id: data.id, ok: false, error: String(error?.message || error) });
  }
};
