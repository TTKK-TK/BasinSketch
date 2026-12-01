import { createKernel, summarize } from './kernel.mjs';
import { readRasterFile } from './raster.mjs';
let engine;
self.onmessage = async ({ data }) => {
  try {
    engine ??= createKernel();
    const analyze = await engine;
    let grid = data.grid;
    if (data.file) {
      grid = await readRasterFile(data.file);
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
