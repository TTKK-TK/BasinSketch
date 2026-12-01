import { MAX_CELLS, MAX_DIMENSION, NODATA } from './grid.mjs';
import { cellCenter } from './export.mjs';

function requireID(book, id) {
  if (!Number.isSafeInteger(id) || id < 1 || id > book.count)
    throw RangeError('Depression ID outside inventory.');
  return id - 1;
}

function volume(cmCells, area) {
  const product = cmCells * area;
  return Number.isFinite(product) ? product / 100 : (cmCells / 100) * area;
}

export function metresToStageCm(metres) {
  const cm = metres * 100,
    rounded = Math.round(cm);
  // Decimal metres like 1.15 can land just below a surveyed centimetre in binary.
  return Math.abs(cm - rounded) <= Number.EPSILON * Math.max(1, Math.abs(cm)) ? rounded : cm;
}

/** D8-connected cells with strictly positive depth. IDs follow first cell in row-major order. */
export function inventoryDepressions(grid, analysis) {
  const { cols, rows, elevation, cellSize } = grid;
  const n = cols * rows,
    area = cellSize ** 2;
  if (
    ![cols, rows].every((v) => Number.isInteger(v) && v >= 1 && v <= MAX_DIMENSION) ||
    n > MAX_CELLS ||
    !Number.isFinite(area) ||
    !(cellSize > 0 && area > 0)
  )
    throw RangeError('Invalid terrain dimensions or cell area.');
  const { filled, depth, receiver, labels } = analysis;
  for (const layer of [elevation, filled, depth, receiver, labels]) {
    if (!(layer instanceof Int32Array) || layer.length !== n) throw TypeError('Mismatched terrain layers.');
  }
  let wetCount = 0;
  for (let i = 0; i < n; i++) {
    if (elevation[i] === NODATA) {
      if (depth[i] !== NODATA || filled[i] !== NODATA)
        throw RangeError('NoData mask differs between layers.');
    } else {
      if (depth[i] !== filled[i] - elevation[i] || depth[i] < 0)
        throw RangeError('Invalid filled elevation or depth.');
      if (depth[i] > 0) wetCount++;
    }
  }
  // Each 2x2 tile can intersect only one component that is first encountered inside it.
  const capacity = Math.min(wetCount, Math.ceil(cols / 2) * Math.ceil(rows / 2));
  const marks = new Int32Array(n),
    members = new Uint32Array(wetCount),
    start = new Uint32Array(capacity + 1);
  const fields = {};
  for (const key of ['bottom', 'top', 'floorCell', 'spillCell', 'terminal', 'contacts', 'exits'])
    fields[key] = new Int32Array(capacity);
  fields.depthSum = new Float64Array(capacity);
  const seenContact = new Int32Array(n),
    seenExit = new Int32Array(n);
  let count = 0,
    write = 0,
    totalDepthCmCells = 0;
  for (let first = 0; first < n; first++) {
    if (depth[first] <= 0 || marks[first]) continue;
    const c = count++,
      id = c + 1,
      top = filled[first];
    start[c] = write;
    marks[first] = id;
    members[write++] = first;
    let floorCell = first,
      sum = 0,
      contacts = 0,
      exits = 0;
    for (let read = start[c]; read < write; read++) {
      const i = members[read],
        col = i % cols,
        row = Math.floor(i / cols);
      if (filled[i] !== top) throw Error('Adjacent filled depression cells must share a spill level.');
      if (elevation[i] < elevation[floorCell] || (elevation[i] === elevation[floorCell] && i < floorCell))
        floorCell = i;
      sum += depth[i];
      const to = receiver[i];
      if (
        to < 0 ||
        to >= n ||
        i === to ||
        Math.abs(col - (to % cols)) > 1 ||
        Math.abs(row - Math.floor(to / cols)) > 1 ||
        filled[to] !== top
      )
        throw Error('Invalid receiver in a filled depression.');
      if (depth[to] === 0 && seenExit[to] !== id) {
        seenExit[to] = id;
        exits++;
      }
      for (let y = Math.max(0, row - 1); y <= Math.min(rows - 1, row + 1); y++) {
        for (let x = Math.max(0, col - 1); x <= Math.min(cols - 1, col + 1); x++) {
          const j = y * cols + x;
          if (depth[j] > 0 && !marks[j]) {
            marks[j] = id;
            members[write++] = j;
          } else if (depth[j] === 0 && elevation[j] === top && seenContact[j] !== id) {
            seenContact[j] = id;
            contacts++;
          }
        }
      }
    }
    let spill = floorCell,
      steps = 0;
    while (marks[spill] === id) {
      if (++steps > write - start[c]) throw Error('Cycle in representative depression path.');
      spill = receiver[spill];
    }
    const terminal = labels[floorCell];
    if (!exits || !contacts || terminal < 0 || terminal >= n || receiver[terminal] !== -1)
      throw Error('Missing modeled depression outlet.');
    fields.bottom[c] = elevation[floorCell];
    fields.top[c] = top;
    fields.floorCell[c] = floorCell;
    fields.spillCell[c] = spill;
    fields.terminal[c] = terminal;
    fields.contacts[c] = contacts;
    fields.exits[c] = exits;
    fields.depthSum[c] = sum;
    totalDepthCmCells += sum;
  }
  start[count] = write;
  if (![area * n, (totalDepthCmCells / 100) * area].every(Number.isFinite))
    throw RangeError('Physical footprint or storage exceeds numeric range.');
  for (const key of Object.keys(fields)) fields[key] = fields[key].slice(0, count);
  return {
    count,
    cols,
    rows,
    cellArea: area,
    wetCount,
    totalDepthCmCells,
    capacity: volume(totalDepthCmCells, area),
    marks,
    members,
    offsets: start.slice(0, count + 1),
    ...fields,
  };
}

export function depressionInfo(book, id) {
  const c = requireID(book, id),
    cells = book.offsets[c + 1] - book.offsets[c];
  return {
    id,
    cells,
    area: cells * book.cellArea,
    floorCm: book.bottom[c],
    spillCm: book.top[c],
    maxDepthCm: book.top[c] - book.bottom[c],
    depthCmCells: book.depthSum[c],
    capacity: volume(book.depthSum[c], book.cellArea),
    floorCell: book.floorCell[c],
    spillCell: book.spillCell[c],
    terminal: book.terminal[c],
    rimContacts: book.contacts[c],
    routedExits: book.exits[c],
  };
}

/** Recorded route from the deterministic lowest cell through the first dry rim cell. */
export function spillPath(book, receiver, id) {
  const component = depressionInfo(book, id);
  let current = component.floorCell;
  const result = [];
  while (book.marks[current] === id) {
    if (result.length >= component.cells) throw RangeError('Invalid depression receiver path.');
    result.push(current);
    current = receiver[current];
  }
  if (current !== component.spillCell)
    throw RangeError('Receiver and inventory belong to different terrains.');
  result.push(current);
  return Uint32Array.from(result);
}

/** Precompute unique floor elevations and exact cm-cell volumes at each elevation. */
export function storageCurve(grid, book, id) {
  const c = requireID(book, id),
    from = book.offsets[c],
    to = book.offsets[c + 1],
    floors = new Int32Array(to - from);
  for (let p = from; p < to; p++) floors[p - from] = grid.elevation[book.members[p]];
  floors.sort();
  let knots = 2;
  for (let i = 1; i < floors.length; i++) if (floors[i] !== floors[i - 1]) knots++;
  const levels = new Int32Array(knots),
    wet = new Uint32Array(knots),
    rightWet = new Uint32Array(knots),
    volumes = new Float64Array(knots);
  let p = 0,
    sum = 0,
    k = 0;
  while (p < floors.length) {
    const z = floors[p];
    levels[k] = z;
    wet[k] = p;
    volumes[k] = z * p - sum;
    let end = p + 1;
    while (end < floors.length && floors[end] === z) end++;
    rightWet[k++] = end;
    sum += (end - p) * z;
    p = end;
  }
  const top = book.top[c];
  levels[k] = top;
  wet[k] = p;
  rightWet[k] = p;
  volumes[k] = top * p - sum;
  if (volumes.at(-1) !== book.depthSum[c]) throw Error('Stage curve differs from the inventory capacity.');
  return { id, cellArea: book.cellArea, levels, wet, rightWet, volumes };
}

export function stageAt(curve, stageCm) {
  const z = curve.levels;
  if (!Number.isFinite(stageCm) || stageCm < z[0] || stageCm > z[z.length - 1])
    throw RangeError('Stage is outside the floor-to-spill interval.');
  let left = 0,
    right = z.length;
  while (left + 1 < right) {
    const mid = Math.floor((left + right) / 2);
    if (z[mid] <= stageCm) left = mid;
    else right = mid;
  }
  const wetCells = stageCm === z[left] ? curve.wet[left] : curve.rightWet[left];
  const cmCells = curve.volumes[left] + (stageCm - z[left]) * curve.rightWet[left];
  return {
    stageCm,
    wetCells,
    wetArea: wetCells * curve.cellArea,
    depthCmCells: cmCells,
    storage: volume(cmCells, curve.cellArea),
    fraction: cmCells / curve.volumes[curve.volumes.length - 1],
  };
}

export function* inventoryCSV(grid, book) {
  yield 'id,cells,area_grid_units2,floor_m,spill_m,max_depth_m,depth_cm_cells,capacity_m_grid_units2,floor_index,spill_index,spill_x,spill_y,terminal_index,rim_contacts,routed_exits\r\n';
  let rows = [];
  for (let id = 1; id <= book.count; id++) {
    const d = depressionInfo(book, id),
      p = cellCenter(grid, d.spillCell);
    rows.push(
      [
        id,
        d.cells,
        d.area,
        d.floorCm / 100,
        d.spillCm / 100,
        d.maxDepthCm / 100,
        d.depthCmCells,
        d.capacity,
        d.floorCell,
        d.spillCell,
        p.x,
        p.y,
        d.terminal,
        d.rimContacts,
        d.routedExits,
      ].join(','),
    );
    if (rows.length === 512) {
      yield rows.join('\r\n') + '\r\n';
      rows = [];
    }
  }
  if (rows.length) yield rows.join('\r\n') + '\r\n';
}

export function* curveCSV(curve) {
  yield 'id,stage_m,wet_cells,wet_area_grid_units2,cells_immediately_above,depth_cm_cells,storage_m_grid_units2\r\n';
  let rows = [];
  for (let i = 0; i < curve.levels.length; i++) {
    rows.push(
      [
        curve.id,
        curve.levels[i] / 100,
        curve.wet[i],
        curve.wet[i] * curve.cellArea,
        i + 1 < curve.levels.length ? curve.rightWet[i] : '',
        curve.volumes[i],
        volume(curve.volumes[i], curve.cellArea),
      ].join(','),
    );
    if (rows.length === 512) {
      yield rows.join('\r\n') + '\r\n';
      rows = [];
    }
  }
  if (rows.length) yield rows.join('\r\n') + '\r\n';
}
