import { NODATA } from './kernel.mjs';

/** Sparse brush history: cost per action depends on its radius, not raster size. */
export class TerrainEditor {
  constructor(grid) {
    this.grid = grid;
    this.past = [];
    this.future = [];
  }
  paint(index, radius, metres) {
    const { cols, rows, elevation } = this.grid;
    if (!Number.isInteger(index) || index < 0 || index >= cols * rows || elevation[index] === NODATA)
      return false;
    if (
      !Number.isInteger(radius) ||
      radius < 0 ||
      radius > 24 ||
      !Number.isFinite(metres) ||
      Math.abs(metres) > 10000
    )
      throw RangeError('Invalid brush width or strength.');
    const x = index % cols,
      y = Math.floor(index / cols),
      patch = [];
    for (let r = Math.max(0, y - radius); r <= Math.min(rows - 1, y + radius); r++) {
      for (let c = Math.max(0, x - radius); c <= Math.min(cols - 1, x + radius); c++) {
        const distance = Math.hypot(c - x, r - y);
        if (distance > radius) continue;
        const i = r * cols + c,
          old = elevation[i];
        if (old === NODATA) continue;
        const factor = radius === 0 ? 1 : 1 - (0.65 * distance) / radius;
        const next = Math.max(
          -1_000_000_000,
          Math.min(1_000_000_000, old + Math.sign(metres) * Math.round(Math.abs(metres) * 100 * factor))
        );
        if (next !== old) {
          patch.push([i, old, next]);
          elevation[i] = next;
        }
      }
    }
    if (!patch.length) return false;
    this.past.push(patch);
    if (this.past.length > 128) this.past.shift();
    this.future.length = 0;
    return true;
  }
  undo() {
    const patch = this.past.pop();
    if (!patch) return false;
    for (const [i, before] of patch) this.grid.elevation[i] = before;
    this.future.push(patch);
    return true;
  }
  redo() {
    const patch = this.future.pop();
    if (!patch) return false;
    for (const [i, , after] of patch) this.grid.elevation[i] = after;
    this.past.push(patch);
    return true;
  }
}
