import {readRasterFile} from '../web/raster.mjs';
import { createKernel } from '../web/kernel.mjs';
import { compareTerrain, terrainSnapshot, saddleTerrain } from '../web/change.mjs';

const kernel = createKernel();
async function load(file) {
  return readRasterFile(file);
}
self.onmessage = async ({ data }) => {
  try {
    const solve = await kernel;
    const a = data.before ? await load(data.before) : saddleTerrain();
    const b = data.after ? await load(data.after) : saddleTerrain();
    if (!data.after) b.elevation[3 * b.cols + 8] = Math.round(data.gate * 100);
    const aa = solve(a),
      bb = solve(b);
    const { classes, routes, summary } = compareTerrain(terrainSnapshot(a, aa), b, bb);
    const grid = {
      cols: a.cols,
      rows: a.rows,
      cellSize: a.cellSize,
      xllCorner: a.xllCorner,
      yllCorner: a.yllCorner,
    };
    self.postMessage(
      {
        ok: true,
        grid,
        classes,
        routes,
        summary,
        beforeLabels: aa.labels,
        afterLabels: bb.labels,
        beforeElevation: a.elevation,
        afterElevation: b.elevation,
      },
      [classes.buffer, aa.labels.buffer, bb.labels.buffer, a.elevation.buffer, b.elevation.buffer]
    );
  } catch (e) {
    self.postMessage({ ok: false, error: e.message });
  }
};
