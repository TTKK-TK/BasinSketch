import { MAX_CELLS, MAX_DIMENSION, NODATA } from './grid.mjs';
import { cellCenter } from './export.mjs';

export const SOURCE = 1, JUNCTION = 2, OUTLET = 4;
const maxTextChars = 32 * 1024 * 1024;

function shape(grid) {
  const { cols, rows, cellSize, xllCorner, yllCorner } = grid;
  const n = cols * rows;
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1 ||
      cols > MAX_DIMENSION || rows > MAX_DIMENSION || n > MAX_CELLS ||
      !(grid.elevation instanceof Int32Array) || grid.elevation.length !== n) throw new RangeError('Invalid terrain grid.');
  const xmax = xllCorner + cols * cellSize, ymax = yllCorner + rows * cellSize;
  if (![cellSize, xllCorner, yllCorner, xmax, ymax, n * cellSize * Math.SQRT2].every(Number.isFinite) || cellSize <= 0 ||
      xllCorner + cellSize <= xllCorner || yllCorner + cellSize <= yllCorner || xmax - cellSize >= xmax || ymax - cellSize >= ymax) {
    throw new RangeError('Invalid spatial coordinates or scale.');
  }
  return n;
}

function layers(analysis, n, names) {
  for (const name of names) {
    if (!(analysis?.[name] instanceof Int32Array) || analysis[name].length !== n) {
      throw new TypeError('Missing matching Int32 terrain layer: ' + name);
    }
  }
}

function edgeType(i, target, cols, n) {
  if (target < 0 || target >= n) throw new RangeError('Receiver points outside the raster.');
  const dx = Math.abs(i % cols - target % cols);
  const dy = Math.abs(Math.floor(i / cols) - Math.floor(target / cols));
  if (dx > 1 || dy > 1 || dx + dy === 0) throw new RangeError('Receiver is not a distinct D8 neighbor.');
  return dx && dy ? 2 : 1;
}

/** Select channel cells by upstream drainage count, then decompose the D8 DAG into reaches. */
export function extractNetwork(grid, analysis, minCells = 1) {
  const n = shape(grid);
  layers(analysis, n, ['receiver', 'accumulation', 'labels']);
  if (!Number.isSafeInteger(minCells) || minCells < 1) throw new RangeError('Threshold must be a positive integer cell count.');
  const { receiver, accumulation, labels } = analysis;
  const indegree = new Uint8Array(n), expectedInflow = new Uint32Array(n);
  let activeCells = 0, edgeCount = 0, contributingCells = 0;
  for (let i = 0; i < n; i++) {
    const to = receiver[i], a = accumulation[i], exit = labels[i];
    if (grid.elevation[i] === NODATA) {
      if (to !== -2 || a !== 0 || exit !== -2) throw new Error('NoData cell has flow values.');
      continue;
    }
    if (a < 1 || a > n || exit < 0 || exit >= n || receiver[exit] !== -1 || grid.elevation[exit] === NODATA) {
      throw new Error('Invalid upstream count or terminal label.');
    }
    const active = a >= minCells;
    if (active) activeCells++;
    if (to === -1) {
      if (exit !== i) throw new Error('A terminal outlet must label itself.');
      if (active) contributingCells += a;
      continue;
    }
    edgeType(i, to, grid.cols, n);
    if (grid.elevation[to] === NODATA || labels[to] !== exit || accumulation[to] <= a) {
      throw new Error('Receiver violates drainage direction or terminal labels.');
    }
    expectedInflow[to] += a;
    if (active) { indegree[to]++; edgeCount++; }
  }
  const nodeFlags = new Uint8Array(n), order = new Uint8Array(n);
  const queue = new Uint32Array(activeCells);
  let sourceCount = 0, junctionCount = 0, outletCount = 0, isolatedCount = 0, segmentCount = 0;
  let queued = 0;
  for (let i = 0; i < n; i++) {
    if (grid.elevation[i] === NODATA) continue;
    if (expectedInflow[i] + 1 !== accumulation[i]) throw new Error('Accumulation is inconsistent with direct inflows.');
    if (accumulation[i] < minCells) continue;
    if (indegree[i] === 0) {
      nodeFlags[i] |= SOURCE; sourceCount++; order[i] = 1; queue[queued++] = i;
    } else if (indegree[i] >= 2) {
      nodeFlags[i] |= JUNCTION; junctionCount++;
    }
    if (receiver[i] === -1) {
      nodeFlags[i] |= OUTLET; outletCount++;
      if (indegree[i] === 0) isolatedCount++;
    } else if (indegree[i] !== 1) segmentCount++;
  }

  const pending = indegree.slice(), tied = new Uint8Array(n);
  let maxOrder = 0;
  for (let head = 0; head < queued; head++) {
    const i = queue[head], to = receiver[i], rank = order[i];
    if (rank > maxOrder) maxOrder = rank;
    if (to < 0) continue;
    if (rank > order[to]) { order[to] = rank; tied[to] = 0; }
    else if (rank === order[to]) tied[to] = 1;
    if (--pending[to] === 0) {
      order[to] += tied[to]; queue[queued++] = to;
    }
  }
  if (queued !== activeCells) throw new Error('Channel graph contains a cycle.');

  const segments = {
    offsets: new Uint32Array(segmentCount + 1), vertices: new Uint32Array(edgeCount + segmentCount),
    order: new Uint8Array(segmentCount), length: new Float64Array(segmentCount),
    startUpstreamCells: new Uint32Array(segmentCount), endUpstreamCells: new Uint32Array(segmentCount),
    outlet: new Uint32Array(segmentCount),
  };
  let segment = 0, vertex = 0, diagonalEdges = 0;
  for (let start = 0; start < n; start++) {
    if (!(nodeFlags[start] & (SOURCE | JUNCTION)) || receiver[start] < 0) continue;
    segments.offsets[segment] = vertex;
    segments.vertices[vertex++] = start;
    let here = start, diagonal = 0, steps = 0;
    do {
      const next = receiver[here];
      if (edgeType(here, next, grid.cols, n) === 2) diagonal++;
      steps++;
      here = next; segments.vertices[vertex++] = here;
    } while (nodeFlags[here] === 0);
    segments.order[segment] = order[start];
    segments.startUpstreamCells[segment] = accumulation[start]; segments.endUpstreamCells[segment] = accumulation[here];
    segments.outlet[segment] = labels[start];
    segments.length[segment] = (steps - diagonal + diagonal * Math.SQRT2) * grid.cellSize;
    diagonalEdges += diagonal; segment++;
  }
  segments.offsets[segment] = vertex;
  const totalLength = (edgeCount - diagonalEdges + diagonalEdges * Math.SQRT2) * grid.cellSize;
  return { cols: grid.cols, rows: grid.rows, cellSize: grid.cellSize, xllCorner: grid.xllCorner, yllCorner: grid.yllCorner,
    minCells, activeCells, edgeCount, sourceCount, junctionCount, outletCount,
    isolatedCount, segmentCount, maxOrder, totalLength, contributingCells, order, nodeFlags, segments };
}

/** Exact downstream profile: cell centres are connected in the input grid's horizontal units. */
export function longitudinalProfile(grid, analysis, startIndex) {
  const n = shape(grid);
  layers(analysis, n, ['receiver', 'accumulation', 'labels', 'filled', 'depth']);
  if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex >= n || grid.elevation[startIndex] === NODATA) {
    throw new RangeError('Choose a valid terrain cell for a profile.');
  }
  const { receiver, accumulation, labels, filled, depth } = analysis;
  const exit = labels[startIndex];
  let count = 0;
  for (let i = startIndex; ; i = receiver[i]) {
    count++;
    if (count > n || grid.elevation[i] === NODATA || labels[i] !== exit || accumulation[i] < 1 ||
        accumulation[i] > n || filled[i] < grid.elevation[i] || depth[i] !== filled[i] - grid.elevation[i]) {
      throw new Error('Inconsistent downstream profile data.');
    }
    const next = receiver[i];
    if (next === -1) {
      if (i !== exit) throw new Error('Profile does not end at its labeled outlet.');
      break;
    }
    edgeType(i, next, grid.cols, n);
    if (accumulation[next] <= accumulation[i] || filled[next] > filled[i]) throw new Error('Invalid downstream profile direction.');
  }
  const indices = new Uint32Array(count), distance = new Float64Array(count), elevationCM = new Int32Array(count);
  const filledCM = new Int32Array(count), fillDepthCM = new Int32Array(count), upstreamCells = new Uint32Array(count);
  let cell = startIndex, diagonal = 0;
  for (let k = 0; k < count; k++) {
    indices[k] = cell; elevationCM[k] = grid.elevation[cell]; filledCM[k] = filled[cell];
    fillDepthCM[k] = depth[cell]; upstreamCells[k] = accumulation[cell];
    distance[k] = (k - diagonal + diagonal * Math.SQRT2) * grid.cellSize;
    if (k + 1 < count) {
      const next = receiver[cell];
      if (edgeType(cell, next, grid.cols, n) === 2) diagonal++;
      cell = next;
    }
  }
  return { cols: grid.cols, rows: grid.rows, cellSize: grid.cellSize, xllCorner: grid.xllCorner, yllCorner: grid.yllCorner,
    startIndex, endIndex: cell, length: distance[count - 1],
    indices, distance, elevationCM, filledCM, fillDepthCM, upstreamCells };
}

/** Display positions only. Preserve endpoints and the original-elevation envelope in each bucket. */
export function profileDisplayIndices(profile, maxPoints = 256) {
  const n = profile.indices.length;
  if (!Number.isInteger(maxPoints) || maxPoints < 2 || maxPoints > 65_536) throw new RangeError('Display limit must be 2–65,536.');
  if (n <= maxPoints) return Uint32Array.from({ length: n }, (_, i) => i);
  const out = [0], buckets = Math.floor((maxPoints - 2) / 2);
  if (!buckets && maxPoints === 3) out.push(Math.floor(n / 2));
  for (let b = 0; b < buckets; b++) {
    const first = 1 + Math.floor(b * (n - 2) / buckets), stop = 1 + Math.floor((b + 1) * (n - 2) / buckets);
    let low = first, high = first;
    for (let k = first + 1; k < stop; k++) {
      if (profile.elevationCM[k] < profile.elevationCM[low]) low = k;
      if (profile.elevationCM[k] >= profile.elevationCM[high]) high = k;
    }
    out.push(Math.min(low, high)); if (low !== high) out.push(Math.max(low, high));
  }
  out.push(n - 1);
  return Uint32Array.from(out);
}

function checkExportGrid(grid, product) {
  shape(grid);
  for (const key of ['cols', 'rows', 'cellSize', 'xllCorner', 'yllCorner']) {
    if (grid[key] !== product[key]) throw new RangeError('Export grid extent or resolution does not match.');
  }
}

function checkNetworkExport(grid, net) {
  checkExportGrid(grid, net);
  const s = net.segmentCount, v = net.segments;
  if (!Number.isInteger(s) || s < 0 || s > grid.cols * grid.rows || !v || !(v.offsets instanceof Uint32Array) ||
      v.offsets.length !== s + 1 || v.offsets[0] !== 0 || !(v.vertices instanceof Uint32Array) ||
      v.vertices.length !== v.offsets[s] || v.vertices.length > 2 * grid.cols * grid.rows) throw new TypeError('Invalid packed reaches.');
  for (const [name, Type] of [['order', Uint8Array], ['length', Float64Array], ['startUpstreamCells', Uint32Array],
    ['endUpstreamCells', Uint32Array], ['outlet', Uint32Array]]) {
    if (!(v[name] instanceof Type) || v[name].length !== s) throw new TypeError('Invalid reach column: ' + name);
  }
  for (let i = 0; i < s; i++) {
    if (v.offsets[i + 1] < v.offsets[i] + 2 || !Number.isFinite(v.length[i]) || v.length[i] <= 0) {
      throw new RangeError('Invalid reach geometry.');
    }
  }
}

function* textChunks(tokens) {
  let chunk = '';
  for (const token of tokens) {
    if (chunk.length + token.length > 65_536) { yield chunk; chunk = ''; }
    chunk += token;
  }
  if (chunk) yield chunk;
}

function collect(chunks) {
  const parts = []; let length = 0;
  for (const chunk of chunks) {
    if ((length += chunk.length) > maxTextChars) throw new RangeError('Text exceeds 32 MiB. Use the chunked writer or a higher stream threshold.');
    parts.push(chunk);
  }
  return parts.join('');
}

function* coords(grid, segments, segment) {
  const first = segments.offsets[segment], last = segments.offsets[segment + 1];
  for (let k = first; k < last; k++) {
    const { x, y } = cellCenter(grid, segments.vertices[k]);
    yield (k === first ? '' : ',') + x + ' ' + y;
  }
}

function* wktTokens(grid, net) {
  checkNetworkExport(grid, net);
  if (!net.segmentCount) { yield 'MULTILINESTRING EMPTY'; return; }
  yield 'MULTILINESTRING (';
  for (let s = 0; s < net.segmentCount; s++) {
    yield s ? ',(' : '('; yield* coords(grid, net.segments, s); yield ')';
  }
  yield ')';
}

function* csvTokens(grid, net) {
  checkNetworkExport(grid, net);
  yield 'segment_id,order,start_cell,end_cell,outlet_cell,edge_count,length_grid_units,start_upstream_cells,end_upstream_cells,wkt\r\n';
  const v = net.segments;
  for (let s = 0; s < net.segmentCount; s++) {
    const first = v.offsets[s], last = v.offsets[s + 1];
    yield [s + 1, v.order[s], v.vertices[first], v.vertices[last - 1], v.outlet[s], last - first - 1, v.length[s],
      v.startUpstreamCells[s], v.endUpstreamCells[s]].join(',') + ',"LINESTRING (';
    yield* coords(grid, v, s); yield ')"\r\n';
  }
}

function* profileTokens(grid, p) {
  checkExportGrid(grid, p);
  if (!(p.indices instanceof Uint32Array) || p.indices.length < 1 || p.indices.length > grid.cols * grid.rows) {
    throw new TypeError('Invalid profile cell indices.');
  }
  for (const [name, Type] of [['distance', Float64Array], ['elevationCM', Int32Array], ['filledCM', Int32Array],
    ['fillDepthCM', Int32Array], ['upstreamCells', Uint32Array]]) {
    if (!(p[name] instanceof Type) || p[name].length !== p.indices.length) throw new TypeError('Invalid profile column: ' + name);
  }
  yield 'step,cell,row,col,x,y,distance_grid_units,elevation_cm,filled_cm,fill_depth_cm,upstream_cells\r\n';
  for (let k = 0; k < p.indices.length; k++) {
    if (!Number.isFinite(p.distance[k])) throw new RangeError('Invalid profile distance.');
    const cell = p.indices[k], { row, col, x, y } = cellCenter(grid, cell);
    yield [k, cell, row, col, x, y, p.distance[k], p.elevationCM[k], p.filledCM[k], p.fillDepthCM[k], p.upstreamCells[k]].join(',') + '\r\n';
  }
}

export const networkWKTChunks = (grid, net) => textChunks(wktTokens(grid, net));
export const networkCSVChunks = (grid, net) => textChunks(csvTokens(grid, net));
export const profileCSVChunks = (grid, p) => textChunks(profileTokens(grid, p));
export const networkWKT = (grid, net) => collect(networkWKTChunks(grid, net));
export const networkCSV = (grid, net) => collect(networkCSVChunks(grid, net));
export const profileCSV = (grid, p) => collect(profileCSVChunks(grid, p));
