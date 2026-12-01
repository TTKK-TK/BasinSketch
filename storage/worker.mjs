import {readRasterFile} from '../web/raster.mjs';
import { createKernel } from '../web/kernel.mjs';
import { inventoryDepressions } from '../web/storage.mjs';

self.onmessage = async ({ data }) => {
  try {
    let grid;
    if (data.file) {
      grid = await readRasterFile(data.file);
    } else {
      const reply = await fetch(new URL('../examples/demo.asc', import.meta.url));
      if (!reply.ok) throw Error('无法读取示例地形。');
      grid = await readRasterFile(await reply.blob());
    }
    const solve = await createKernel(),
      analysis = solve(grid);
    const book = inventoryDepressions(grid, analysis),
      top = [];
    for (let id = 1; id <= book.count; id++) {
      let j = top.length;
      while (j > 0 && book.depthSum[top[j - 1] - 1] < book.depthSum[id - 1]) j--;
      if (j < 24) {
        top.splice(j, 0, id);
        if (top.length > 24) top.pop();
      }
    }
    const { receiver } = analysis;
    const buffers = [
      grid.elevation.buffer,
      receiver.buffer,
      ...Object.values(book)
        .filter(ArrayBuffer.isView)
        .map((v) => v.buffer),
    ];
    self.postMessage({ grid, book, top, receiver }, [...new Set(buffers)]);
  } catch (e) {
    self.postMessage({ error: e.message || String(e) });
  }
};
