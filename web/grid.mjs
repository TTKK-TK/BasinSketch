/** ESRI ASCII interchange. Raster rows start in the north; stored heights are cm. */
export const NODATA = -2147483648;
export const MAX_CELLS = 1_048_576;
export const MAX_DIMENSION = 2048;
export const MAX_ELEVATION_CM = 1_000_000_000;
const fallbackMarker = '-10000001'; // Metres, outside the accepted physical range.
const keys = new Set(['ncols', 'nrows', 'xllcorner', 'yllcorner', 'xllcenter', 'yllcenter', 'cellsize', 'nodata_value']);
const numeric = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/u;

function dimensions(cols, rows) {
  if (![cols, rows].every(n => Number.isSafeInteger(n) && n >= 1 && n <= MAX_DIMENSION) || cols * rows > MAX_CELLS) {
    throw new RangeError(`Grid dimensions must be 1–${MAX_DIMENSION} per side and at most ${MAX_CELLS} cells.`);
  }
}

function decimal(source) {
  if (typeof source !== 'string' || source.length > 96) throw new TypeError('Invalid or overly long decimal token.');
  const match = numeric.exec(source);
  if (!match) throw new TypeError('Expected a finite decimal number.');
  const fraction = match[3] ?? match[4] ?? '';
  let digits = ((match[2] ?? '') + fraction).replace(/^0+/u, '');
  let exponent = Number(match[5] ?? 0) - fraction.length;
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 10_000) throw new RangeError('Decimal exponent exceeds the supported range.');
  if (!digits) return { negative: false, digits: '0', exponent: 0 };
  const without = digits.replace(/0+$/u, '');
  exponent += digits.length - without.length;
  digits = without;
  return { negative: match[1] === '-', digits, exponent };
}

function equalDecimal(a, b) {
  return a.negative === b.negative && a.exponent === b.exponent && a.digits === b.digits;
}

function centimeters(d) {
  if (d.digits === '0') return 0;
  // Work on the lexical decimal; 1.005 and -1.005 must round symmetrically,
  // independent of their nearest binary floating-point representations.
  const places = d.digits.length + d.exponent + 2;
  if (places > 10) throw new RangeError('Elevation is outside the supported centimetre range.');
  if (places < 0) return 0;
  let magnitude;
  if (places >= d.digits.length) magnitude = Number(d.digits) * 10 ** (places - d.digits.length);
  else magnitude = (places ? Number(d.digits.slice(0, places)) : 0) + (d.digits.charCodeAt(places) >= 53 ? 1 : 0);
  if (magnitude > MAX_ELEVATION_CM) throw new RangeError('Elevation is outside the supported centimetre range.');
  return d.negative && magnitude ? -magnitude : magnitude;
}

function numericHeader(source) {
  const d = decimal(source);
  const value = Number(source);
  if (!Number.isFinite(value) || (value === 0 && d.digits !== '0')) throw new RangeError('Header value cannot be represented as a finite coordinate.');
  return value;
}

function spatial(cols, rows, cellSize, xll, yll, xOrigin, yOrigin) {
  if (xOrigin !== yOrigin || !['corner', 'center'].includes(xOrigin)) throw new TypeError('X and Y origins must both use corner or both use center.');
  if (![xll, yll, cellSize].every(Number.isFinite) || cellSize <= 0) throw new RangeError('Coordinates must be finite and cellsize must be positive.');
  const shift = xOrigin === 'center' ? cellSize / 2 : 0;
  const xllCorner = xll - shift, yllCorner = yll - shift;
  const xmax = xllCorner + cols * cellSize, ymax = yllCorner + rows * cellSize;
  const area = cols * rows * cellSize * cellSize;
  if (![xllCorner, yllCorner, xmax, ymax, area].every(Number.isFinite) || area <= 0 ||
    xllCorner + cellSize <= xllCorner || yllCorner + cellSize <= yllCorner ||
    xmax - cellSize >= xmax || ymax - cellSize >= ymax ||
    (xOrigin === 'center' && (xllCorner === xll || yllCorner === yll))) {
    throw new RangeError('Cell size or coordinates lose raster extent precision.');
  }
  return { cols, rows, cellSize, xll, yll, xOrigin, yOrigin, xllCorner, yllCorner };
}

export { spatial as gridGeometry };

export function parseASCII(text) {
  if (typeof text !== 'string' || text.length > 32 * 1024 * 1024) throw new RangeError('ASCII grid must be text of at most 32 Mi characters.');
  const tokens = text.matchAll(/\S+/gu);
  const header = new Map();
  let next = tokens.next();
  while (!next.done && keys.has(next.value[0].toLowerCase())) {
    const key = next.value[0].toLowerCase();
    if (header.has(key)) throw new Error(`Duplicate ${key} header.`);
    const value = tokens.next();
    if (value.done) throw new Error(`Missing value for ${key}.`);
    header.set(key, value.value[0]);
    next = tokens.next();
  }
  function required(key) {
    if (!header.has(key)) throw new Error(`Missing ${key} header.`);
    return header.get(key);
  }
  function axis(prefix) {
    const corner = header.has(prefix + 'corner'), center = header.has(prefix + 'center');
    if (corner === center) throw new Error(`Supply exactly one ${prefix}corner or ${prefix}center header.`);
    const mode = corner ? 'corner' : 'center';
    return [numericHeader(header.get(prefix + mode)), mode];
  }
  const ncols = required('ncols'), nrows = required('nrows');
  if (!/^\+?\d{1,16}$/u.test(ncols) || !/^\+?\d{1,16}$/u.test(nrows)) throw new TypeError('ncols and nrows must be positive integer tokens.');
  const cols = Number(ncols), rows = Number(nrows);
  dimensions(cols, rows);
  const [xll, xOrigin] = axis('xll'), [yll, yOrigin] = axis('yll');
  const geo = spatial(cols, rows, numericHeader(required('cellsize')), xll, yll, xOrigin, yOrigin);
  const noDataText = header.get('nodata_value') ?? '-9999';
  const noDataValue = numericHeader(noDataText), marker = decimal(noDataText);
  const data = new Int32Array(cols * rows);
  let index = 0;
  while (!next.done) {
    if (index === data.length) throw new Error(`Too many cells; expected ${data.length}.`);
    try {
      const d = decimal(next.value[0]);
      data[index] = equalDecimal(d, marker) ? NODATA : centimeters(d);
    } catch (error) {
      throw new Error(`Invalid cell at row ${Math.floor(index / cols) + 1}, column ${index % cols + 1}: ${error.message}`);
    }
    index++;
    next = tokens.next();
  }
  if (index !== data.length) throw new Error(`Expected ${data.length} cells, got ${index}.`);
  return { ...geo, noDataValue, noDataText, elevation: data };
}

function meterText(cm) {
  const value = Math.abs(cm), whole = Math.floor(value / 100), remainder = value % 100;
  const sign = cm < 0 ? '-' : '';
  return sign + whole + (remainder ? '.' + String(remainder).padStart(2, '0') : '');
}

export function writeASCII(grid) {
  const { cols, rows, elevation } = grid;
  dimensions(cols, rows);
  const { xll, yll, xOrigin, yOrigin, cellSize } = spatial(cols, rows, grid.cellSize, grid.xll ?? 0, grid.yll ?? 0,
    grid.xOrigin ?? 'corner', grid.yOrigin ?? 'corner');
  if (!(Array.isArray(elevation) || ArrayBuffer.isView(elevation)) || elevation.length !== cols * rows) throw new TypeError('Elevation array length must match grid dimensions.');
  const noData = grid.noDataValue ?? -9999;
  if (!Number.isFinite(noData)) throw new TypeError('NoData marker must be finite.');
  let markerText = grid.noDataText && Number(grid.noDataText) === noData ? grid.noDataText : String(noData);
  numericHeader(markerText);
  const marker = decimal(markerText);
  // A valid input such as -9999.001 m can round to the *original* missing
  // value -9999 m. Switch to a nonphysical marker so reimport keeps that cell.
  const markerCM = marker.exponent >= -2 && Math.abs(noData) <= MAX_ELEVATION_CM / 100 ? centimeters(marker) : null;
  for (const cm of elevation) {
    if (!Number.isInteger(cm) || (cm !== NODATA && Math.abs(cm) > MAX_ELEVATION_CM)) throw new RangeError('Invalid integer centimetre elevation.');
    if (cm === markerCM) markerText = fallbackMarker;
  }
  const lines = [`ncols ${cols}`, `nrows ${rows}`, `xll${xOrigin} ${xll}`, `yll${yOrigin} ${yll}`,
    `cellsize ${cellSize}`, `NODATA_value ${markerText}`];
  for (let r = 0; r < rows; r++) {
    const cells = new Array(cols);
    for (let c = 0; c < cols; c++) {
      const cm = elevation[r * cols + c];
      cells[c] = cm === NODATA ? markerText : meterText(cm);
    }
    lines.push(cells.join(' '));
  }
  return lines.join('\n') + '\n';
}

function hash(x, y, seed) {
  let h = Math.imul(x ^ seed, 0x45d9f3b) ^ Math.imul(y + 71, 0x27d4eb2d);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return ((h ^ (h >>> 13)) >>> 0) / 0xffffffff;
}

const smooth = n => n * n * (3 - 2 * n);
const lerp = (a, b, u) => a + (b - a) * u;
function noise(x, y, seed) {
  const i = Math.floor(x), j = Math.floor(y), a = smooth(x - i), b = smooth(y - j);
  return lerp(lerp(hash(i, j, seed), hash(i + 1, j, seed), a),
    lerp(hash(i, j + 1, seed), hash(i + 1, j + 1, seed), a), b) - 0.5;
}

const twoPi = 2 * Math.PI;
const sq = n => n * n;
const peak = (x, y, cx, cy, sx, sy) => Math.exp(-sq((x - cx) / sx) - sq((y - cy) / sy));

/** Original procedural landform; coordinates are local metres, not a surveyed location. */
export function makeTerrain({ cols = 110, rows = 78, seed = 2026, preset = 'basin' } = {}) {
  dimensions(cols, rows);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('Terrain seed must be an unsigned 32-bit integer.');
  if (!['basin', 'valley'].includes(preset)) throw new Error('Terrain preset must be basin or valley.');
  const data = new Int32Array(cols * rows);
  const phase = (hash(7, 3, seed) - 0.5) * 0.11;
  const main = y => 0.41 + 0.16 * y + 0.097 * Math.sin(twoPi * (0.81 * y + 0.07 + phase));
  const tributaries = [[0.07, 0.60, 0.036], [0.955, 0.79, -0.046]].map(([head, join, bend]) =>
    ({ head, join, bend, mouth: main(join) }));
  const valleyFloor = y => 145 + 133 * (1 - y) + 4 * Math.cos(twoPi * (y + phase));
  const cell = (x, y) => ({ col: Math.round(x * (cols - 1)), row: Math.round(y * (rows - 1)) });
  const bowlX = 0.245, bowlY = 0.72, saddleX = 0.765, saddleY = 0.245;
  for (let row = 0; row < rows; row++) {
    const y = row / Math.max(1, rows - 1);
    const center = main(y), bed = valleyFloor(y), centerCol = Math.round(center * (cols - 1));
    const branches = tributaries.filter(branch => y <= branch.join).map(branch => {
      const t = y / branch.join;
      return { center: lerp(branch.head, branch.mouth, t) + branch.bend * Math.sin(twoPi * t), rise: 20 * (1 - t) };
    });
    for (let col = 0; col < cols; col++) {
      const x = col / Math.max(1, cols - 1);
      const mainDistance = Math.abs(x - center);
      let slope = 315 * mainDistance + 66 * sq(mainDistance);
      let nearest = mainDistance;
      // Two tributaries meet the main stem at known junctions.
      for (const branch of branches) {
        const distance = Math.abs(x - branch.center);
        slope = Math.min(slope, branch.rise + 400 * distance + 50 * sq(distance));
        nearest = Math.min(nearest, distance);
      }
      const offChannel = smooth(Math.min(1, nearest * 9));
      const relief = 136 * peak(x, y, 0.26, 0.17, 0.135, 0.25) + 126 * peak(x, y, 0.90, 0.47, 0.13, 0.19) +
        91 * peak(x, y, 0.055, 0.80, 0.19, 0.29) + 71 * peak(x, y, 0.82, 0.92, 0.17, 0.18);
      const texture = 52 * noise(x * 5, y * 5, seed) + 20 * noise(x * 12, y * 12, seed + 1) +
        7 * noise(x * 26, y * 26, seed + 2);
      let elevation = bed + slope + offChannel * (relief + texture);
      // East/west shoulders rise from a north/south pass. A blending apron
      // joins the analytic saddle to the surrounding mountain texture.
      const u = (x - saddleX) / 0.14, v = (y - saddleY) / 0.16;
      const saddleRadius = Math.hypot(u, v);
      if (saddleRadius < 1) {
        const weight = smooth(Math.min(1, (1 - saddleRadius) / 0.58));
        elevation = lerp(elevation, 320 + 91 * sq(u) - 69 * sq(v), weight);
      }
      if (preset === 'basin') {
        const bx = (x - bowlX) / 0.112, by = (y - bowlY) / 0.125, radius = Math.hypot(bx, by);
        if (radius < 1.30) {
          const weight = smooth(Math.min(1, (1.30 - radius) / 0.54));
          const notch = Math.max(0, bx * 0.707 + by * 0.707);
          const bowl = 145 + 100 * Math.min(1.15, sq(radius)) - 13 * Math.min(1, notch * notch);
          elevation = lerp(elevation, bowl, weight);
        }
      }
      // A narrow continuous thalweg keeps the default centreline descending.
      if (Math.abs(col - centerCol) <= 1) elevation = Math.min(elevation, bed - 4 + 1.5 * Math.abs(col - centerCol));
      data[row * cols + col] = Math.round(elevation * 100);
    }
  }
  return { ...spatial(cols, rows, 25, 0, 0, 'corner', 'corner'), noDataValue: -9999,
    noDataText: '-9999', elevation: data, horizontalUnit: 'metre', seed, preset,
    landmarks: { headwater: cell(main(0), 0), outlet: cell(main(1), 1),
      depression: preset === 'basin' ? cell(bowlX, bowlY) : null, saddle: cell(saddleX, saddleY) } };
}
