import { NODATA } from './grid.mjs';

// Codes are also the values written to the classified ASCII raster.
export const CHANGE = Object.freeze({
  stable: 0,
  terrain: 1,
  receiver: 2,
  outlet: 3,
  gained: 4,
  lost: 5,
  missing: 255,
});

const spatialFields = ['cols', 'rows', 'cellSize', 'xllCorner', 'yllCorner'];

/** The editor mutates elevation. The kernel returns fresh, immutable-by-convention result planes. */
export function terrainSnapshot(grid, analysis) {
  const snapshot = Object.fromEntries(spatialFields.map((key) => [key, grid[key]]));
  snapshot.geoTIFF=grid.geoTIFF;
  snapshot.elevation = grid.elevation.slice();
  snapshot.receiver = analysis.receiver;
  snapshot.labels = analysis.labels;
  snapshot.depth = analysis.depth;
  return snapshot;
}

/** Only paired valid cells contribute a depth/height change. Gains and losses are counted separately. */
export function compareTerrain(baseline, grid, analysis) {
  for(const [key,fallback] of [['epsg',null],['vertical',null],['rasterType',1]]){
    if((baseline.geoTIFF?.[key]??fallback)!==(grid.geoTIFF?.[key]??fallback))throw RangeError('Rasters must have identical CRS and raster registration ('+key+').');
  }
  for (const key of spatialFields) {
    if (!Number.isFinite(baseline[key]) || baseline[key] !== grid[key]) {
      throw new RangeError(
        'Rasters must have identical dimensions, origin and cell size (' + key + ').'
      );
    }
  }
  const n = grid.rows * grid.cols;
  if (!Number.isSafeInteger(n) || n < 1 || n > 1048576) throw new RangeError('Invalid raster size.');
  for (const plane of [
    baseline.elevation,
    baseline.receiver,
    baseline.labels,
    baseline.depth,
    grid.elevation,
    analysis.receiver,
    analysis.labels,
    analysis.depth,
  ]) {
    if (!(plane instanceof Int32Array) || plane.length !== n)
      throw new RangeError('Mismatched raster plane.');
  }
  const classes = new Uint8Array(n);
  const transfers = new Map();
  const s = {
    paired: 0,
    gained: 0,
    lost: 0,
    missingBoth: 0,
    raised: 0,
    lowered: 0,
    changedReceiver: 0,
    changedOutlet: 0,
    reducedFill: 0,
    increasedFill: 0,
    groundDeltaCmSum: 0,
    fillDeltaCmSum: 0,
  };
  for (let i = 0; i < n; i++) {
    const before = baseline.elevation[i],
      after = grid.elevation[i];
    if (before === NODATA || after === NODATA) {
      if (before === after) {
        classes[i] = CHANGE.missing;
        s.missingBoth++;
      } else if (before === NODATA) {
        classes[i] = CHANGE.gained;
        s.gained++;
      } else {
        classes[i] = CHANGE.lost;
        s.lost++;
      }
      continue;
    }
    s.paired++;
    const dh = after - before,
      dd = analysis.depth[i] - baseline.depth[i];
    s.groundDeltaCmSum += dh;
    s.fillDeltaCmSum += dd;
    if (dh > 0) s.raised++;
    if (dh < 0) s.lowered++;
    if (dd > 0) s.increasedFill++;
    if (dd < 0) s.reducedFill++;
    if (dh || dd) classes[i] = CHANGE.terrain;
    if (analysis.receiver[i] !== baseline.receiver[i]) {
      classes[i] = CHANGE.receiver;
      s.changedReceiver++;
    }
    const from = baseline.labels[i],
      to = analysis.labels[i];
    if (from !== to) {
      classes[i] = CHANGE.outlet;
      s.changedOutlet++;
      // This integer remains exact even on the largest supported grid.
      const key = from * n + to;
      transfers.set(key, (transfers.get(key) || 0) + 1);
    }
  }
  const routes = Array.from(transfers, ([key, cells]) => ({
    from: Math.floor(key / n),
    to: key % n,
    cells,
  })).sort((a, b) => b.cells - a.cells || a.from - b.from || a.to - b.to);
  return { classes, routes, summary: s };
}

export function transferCSV(routes, cols) {
  const lines = ['old_outlet_col,old_outlet_row,new_outlet_col,new_outlet_row,common_cells'];
  for (const r of routes) {
    lines.push(
      [r.from % cols, Math.floor(r.from / cols), r.to % cols, Math.floor(r.to / cols), r.cells].join(',')
    );
  }
  return lines.join('\r\n') + '\r\n';
}

/** A small synthetic bowl with a west gate at 12 m and an east gate at 16 m. */
export function saddleTerrain(open = false) {
  const cols = 11,
    rows = 7,
    elevation = new Int32Array(cols * rows).fill(6000);
  const put = (c, r, cm) => {
    elevation[r * cols + c] = cm;
  };
  for (let row = 1; row < rows - 1; row++) {
    for (let col = 3; col <= 7; col++) put(col, row, 400 + 35 * Math.abs(row - 3) + (col % 3) * 8);
    put(1, row, 200 + 40 * Math.abs(row - 3));
    put(9, row, 200 + 40 * Math.abs(row - 3));
  }
  put(0, 3, 0);
  put(10, 3, 0);
  put(2, 3, 1200);
  put(8, 3, open ? 800 : 1600);
  return {
    cols,
    rows,
    elevation,
    cellSize: 10,
    xllCorner: 0,
    yllCorner: 0,
    xll: 0,
    yll: 0,
    xOrigin: 'corner',
    yOrigin: 'corner',
    noDataValue: -9999,
    noDataText: '-9999',
  };
}

export function classificationASCII(grid, classes) {
  // A cell lost from the newer DEM is still evidence, so use the union of both footprints.
  const lines = [
    'ncols ' + grid.cols,
    'nrows ' + grid.rows,
    'xllcorner ' + grid.xllCorner,
    'yllcorner ' + grid.yllCorner,
    'cellsize ' + grid.cellSize,
    'NODATA_value 255',
  ];
  for (let offset = 0; offset < classes.length; offset += grid.cols) {
    lines.push(classes.subarray(offset, offset + grid.cols).join(' '));
  }
  return lines.join('\n') + '\n';
}
