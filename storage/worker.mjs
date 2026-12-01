import { parseASCII } from '../web/grid.mjs';
import { createKernel } from '../web/kernel.mjs';
import { inventoryDepressions } from '../web/storage.mjs';

self.onmessage = async ({ data }) => {
  try {
    let text;
    if (data.file) {
      if (data.file.size > 96 * 1024 * 1024) throw Error('ASC 超过 96 MiB。');
      text = await data.file.text();
    } else {
      const reply = await fetch(new URL('../examples/demo.asc', import.meta.url));
      if (!reply.ok) throw Error('无法读取示例地形。');
      text = await reply.text();
    }
    const grid = parseASCII(text),
      solve = await createKernel(),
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
