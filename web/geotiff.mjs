import { gridGeometry, MAX_CELLS, MAX_DIMENSION, MAX_ELEVATION_CM, NODATA } from './grid.mjs';

const maxBytes = 64 * 1024 * 1024,
  maxBlock = 16 * 1024 * 1024;
const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 };
const asBytes = (input) =>
  input instanceof ArrayBuffer
    ? new Uint8Array(input)
    : ArrayBuffer.isView(input)
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : null;
const get = (view, t, at, le) =>
  t === 1
    ? view.getUint8(at)
    : t === 3
      ? view.getUint16(at, le)
      : t === 4
        ? view.getUint32(at, le)
        : t === 12
          ? view.getFloat64(at, le)
          : NaN;
function checkDims(cols, rows) {
  if (
    ![cols, rows].every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_DIMENSION) ||
    cols * rows > MAX_CELLS
  )
    throw RangeError('Unsupported GeoTIFF raster dimensions.');
}
function directory(input) {
  const bytes = asBytes(input);
  if (!bytes || bytes.byteLength < 8 || bytes.byteLength > maxBytes)
    throw RangeError('Classic GeoTIFF must be 8 bytes to 64 MiB.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    le = bytes[0] === 73;
  if (bytes[1] !== bytes[0] || (!le && bytes[0] !== 77) || view.getUint16(2, le) !== 42)
    throw Error('Expected classic TIFF (II or MM, version 42); BigTIFF is unsupported.');
  const check = (offset, n) => {
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(n) ||
      offset < 0 ||
      n < 0 ||
      offset > bytes.length - n
    )
      throw RangeError('TIFF offset or byte count is outside the file.');
  };
  const at = view.getUint32(4, le);
  check(at, 2);
  if (at < 8 || at % 2) throw Error('Invalid TIFF directory offset.');
  const count = view.getUint16(at, le);
  if (count < 1 || count > 256) throw Error('Expected 1–256 TIFF directory entries.');
  const end = at + 2 + 12 * count;
  check(at, end + 4 - at);
  if (view.getUint32(end, le) !== 0) throw Error('Only one TIFF image directory is supported.');
  const ranges = [
      [0, 8],
      [at, end + 4],
    ],
    tags = new Map();
  for (let i = 0; i < count; i++) {
    const p = at + 2 + i * 12,
      tag = view.getUint16(p, le),
      type = view.getUint16(p + 2, le),
      n = view.getUint32(p + 4, le);
    if (!size[type] || tags.has(tag))
      throw Error('Unknown TIFF field type or duplicate tag ' + tag + '.');
    const length = n * size[type],
      start = length <= 4 ? p + 8 : view.getUint32(p + 8, le);
    check(start, length);
    if (length > 4) {
      if (start < 8 || (start < end + 4 && start + length > at))
        throw Error('TIFF metadata overlaps the header or directory.');
      ranges.push([start, start + length]);
    }
    tags.set(tag, { type, n, start, length });
  }
  function values(tag, types, limit = 4096) {
    const e = tags.get(tag);
    if (!e) return null;
    if (!types.includes(e.type) || e.n < 1 || e.n > limit)
      throw Error('Unsupported type/count for TIFF tag ' + tag + '.');
    return Array.from({ length: e.n }, (_, i) => get(view, e.type, e.start + i * size[e.type], le));
  }
  function one(tag, fallback) {
    return values(tag, [3, 4], 1)?.[0] ?? fallback;
  }
  function ascii(tag, limit = 16384) {
    const e = tags.get(tag);
    if (!e) return null;
    if (e.type !== 2 || !e.n || e.n > limit) throw Error('Invalid TIFF ASCII tag ' + tag + '.');
    const data = bytes.subarray(e.start, e.start + e.n);
    if (data.some((b) => b > 127) || data.at(-1) !== 0)
      throw Error('Expected terminated 7-bit TIFF ASCII data.');
    return String.fromCharCode(...data.subarray(0, -1));
  }
  return { bytes, view, le, tags, ranges, check, values, one, ascii };
}

function geoKeys(t) {
  const dir = t.values(34735, [3], 4096),
    doubles = t.values(34736, [12], 2048) ?? [],
    ascii = t.ascii(34737) ?? '';
  if (!dir) {
    if (doubles.length || ascii) throw Error('GeoTIFF parameters require a GeoKey directory.');
    return { version: 0, keys: [] };
  }
  if (
    dir.length < 4 ||
    dir[0] !== 1 ||
    dir[1] !== 1 ||
    ![0, 1].includes(dir[2]) ||
    dir[3] > 128 ||
    4 + dir[3] * 4 > dir.length
  )
    throw Error('Invalid GeoTIFF key directory.');
  const keys = [],
    seen = new Set();
  for (let n = 0; n < dir[3]; n++) {
    const [id, location, count, offset] = dir.slice(4 + n * 4, 8 + n * 4);
    if (seen.has(id) || count < 1) throw Error('Invalid or repeated GeoKey.');
    seen.add(id);
    let value, kind;
    if (location === 0 && count === 1) {
      kind = 'short';
      value = [offset];
    } else if (location === 34735 && offset >= 4 + dir[3] * 4 && offset + count <= dir.length) {
      kind = 'short';
      value = dir.slice(offset, offset + count);
    } else if (location === 34736 && offset + count <= doubles.length) {
      kind = 'double';
      value = doubles.slice(offset, offset + count);
      if (!value.every(Number.isFinite)) throw Error('Invalid GeoTIFF double parameter.');
    } else if (location === 34737 && offset + count <= ascii.length) {
      kind = 'ascii';
      value = ascii.slice(offset, offset + count);
      if (!value.endsWith('|') || /[\x00-\x1f\x7f]/.test(value))
        throw Error('Invalid GeoTIFF citation.');
    } else throw Error('Invalid GeoKey parameter reference.');
    keys.push({ id, kind, value });
  }
  return { version: dir[2], keys };
}
function crsInfo(keys) {
  const map = new Map(keys.map((k) => [k.id, k]));
  function number(id) {
    const k = map.get(id);
    if (!k) return null;
    if (k.kind !== 'short' || k.value.length !== 1)
      throw Error('Unsupported numeric GeoKey ' + id + '.');
    return k.value[0];
  }
  const rasterType = number(1025) ?? 1,
    model = number(1024),
    epsg = number(3072),
    vertical = number(4096);
  if (![1, 2].includes(rasterType))
    throw Error('Raster registration must be PixelIsArea or PixelIsPoint.');
  if (model === null && epsg === null && keys.every((k) => k.id === 1025 || k.id === 1026))
    return { rasterType, epsg: null, vertical: null };
  if (
    model !== 1 ||
    !(epsg === 3857 || (epsg >= 32601 && epsg <= 32660) || (epsg >= 32701 && epsg <= 32760))
  )
    throw Error(
      'Use EPSG:3857 or a WGS 84 UTM zone in metres; geographic, custom and unknown datums are unsupported.',
    );
  const allowed = new Set([
    1024, 1025, 1026, 2048, 2049, 2050, 2054, 2056, 2057, 2059, 3072, 3073, 3076, 4096, 4097, 4099,
  ]);
  if (keys.some((k) => !allowed.has(k.id)))
    throw Error('Custom projection parameters or unknown GeoKeys are unsupported.');
  for (const [id, v] of [
    [2048, 4326],
    [2050, 6326],
    [2054, 9102],
    [2056, 7030],
    [3076, 9001],
    [4099, 9001],
  ])
    if (number(id) !== null && number(id) !== v)
      throw Error('Conflicting or unsupported CRS/units in GeoKey ' + id + '.');
  for (const [id, v] of [
    [2057, 6378137],
    [2059, 298.257223563],
  ]) {
    const k = map.get(id);
    if (k && (k.kind !== 'double' || k.value.length !== 1 || Math.abs(k.value[0] - v) > 1e-7))
      throw Error('Conflicting WGS 84 ellipsoid parameters.');
  }
  if (vertical !== null && ![5703, 5773].includes(vertical))
    throw Error('Unsupported vertical CRS; supported vertical EPSG codes are 5703 and 5773.');
  return { rasterType, epsg, vertical };
}
function geometry(t, cols, rows, rasterType) {
  const scale = t.values(33550, [12], 3),
    tie = t.values(33922, [12], 6),
    m = t.values(34264, [12], 16);
  let sx, sy, x, y;
  if (m) {
    if (
      scale ||
      tie ||
      m.length !== 16 ||
      ![...m].every(Number.isFinite) ||
      [1, 2, 4, 6, 8, 9, 11, 12, 13, 14].some((i) => m[i] !== 0) ||
      m[15] !== 1 ||
      ![0, 1].includes(m[10])
    )
      throw Error('Rotated, skewed, 3-D or mixed GeoTIFF transforms are unsupported.');
    [sx, x, sy, y] = [m[0], m[3], -m[5], m[7]];
  } else {
    if (
      scale?.length !== 3 ||
      tie?.length !== 6 ||
      ![...scale, ...tie].every(Number.isFinite) ||
      ![0, 1].includes(scale[2]) ||
      tie[2] !== 0 ||
      tie[5] !== 0
    )
      throw Error('Expected a 2-D pixel scale and one model tiepoint.');
    [sx, sy] = scale;
    x = tie[3] - tie[0] * sx;
    y = tie[4] + tie[1] * sy;
  }
  if (!(sx > 0 && sy > 0) || sx !== sy) throw Error('BasinSketch requires square north-up cells.');
  const point = rasterType === 2,
    origin = point ? 'center' : 'corner';
  return gridGeometry(cols, rows, sx, x, y - (point ? rows - 1 : rows) * sy, origin, origin);
}

async function inflate(bytes, length) {
  if (typeof DecompressionStream === 'undefined')
    throw Error('This runtime does not support Deflate GeoTIFFs.');
  // Small input slices also cap native output bursts before JS checks the
  // decoded length. Backpressure prevents feeding the next slice eagerly.
  let cursor = 0;
  const source = new ReadableStream({
    pull(controller) {
      if (cursor === bytes.length) {
        controller.close();
        return;
      }
      const stop = Math.min(cursor + 2048, bytes.length);
      controller.enqueue(bytes.subarray(cursor, stop));
      cursor = stop;
    },
  });
  const reader = source.pipeThrough(new DecompressionStream('deflate')).getReader(),
    out = new Uint8Array(length);
  let p = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (p + value.length > length) {
        await reader.cancel();
        throw Error('Oversized Deflate TIFF block.');
      }
      out.set(value, p);
      p += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  if (p !== length) throw Error('Truncated Deflate TIFF block.');
  return out;
}
function imageBlocks(t, cols, rows, bps, compression) {
  const tiled = [322, 323, 324, 325].some((tag) => t.tags.has(tag));
  if (tiled && [273, 278, 279].some((tag) => t.tags.has(tag)))
    throw Error('Mixed TIFF tile and strip layouts are unsupported.');
  const w = tiled ? t.one(322) : cols,
    h = tiled ? t.one(323) : Math.min(rows, t.one(278, rows));
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || (tiled && (w % 16 || h % 16)))
    throw Error('Invalid TIFF tile or strip dimensions.');
  const across = Math.ceil(cols / w),
    down = Math.ceil(rows / h),
    count = across * down;
  const offsets = t.values(tiled ? 324 : 273, [3, 4], count),
    sizes = t.values(tiled ? 325 : 279, [3, 4], count);
  if (offsets?.length !== count || sizes?.length !== count)
    throw Error('TIFF block offsets or sizes do not match raster layout.');
  const spans = [...t.ranges.map(([a, b]) => ({ a, b, image: false }))],
    blocks = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    const x = (i % across) * w,
      y = Math.floor(i / across) * h,
      rowsStored = tiled ? h : Math.min(h, rows - y),
      length = w * rowsStored * bps;
    const start = offsets[i],
      n = sizes[i];
    t.check(start, n);
    if (
      !n ||
      n > maxBlock + 65536 ||
      !Number.isSafeInteger(length) ||
      length > maxBlock ||
      (total += length) > maxBytes ||
      (compression === 1 && n !== length)
    )
      throw Error('Invalid or oversized TIFF block byte count.');
    spans.push({ a: start, b: start + n, image: true });
    blocks.push({ x, y, w, rowsStored, start, n, length });
  }
  spans.sort((a, b) => a.a - b.a || b.b - a.b);
  let maxAny = 0,
    maxImage = 0;
  for (const v of spans) {
    if ((v.image && v.a < maxAny) || (!v.image && v.a < maxImage))
      throw Error('TIFF image data overlaps metadata or another block.');
    maxAny = Math.max(maxAny, v.b);
    if (v.image) maxImage = Math.max(maxImage, v.b);
  }
  return blocks;
}
// GDAL represents scale, offset and band units as attributes on flat Item
// elements. Accept its bounded flat form without interpreting markup, DTDs or
// external entities. Unrelated descriptive/statistics items are not copied.
function bandTransform(xml) {
  let scale = 1,
    offset = 0;
  if (xml === null) return { scale, offset };
  const root = /^\s*<GDALMetadata>\s*([\s\S]*?)\s*<\/GDALMetadata>\s*$/.exec(xml);
  if (!root) throw Error('Unsupported GDAL metadata XML.');
  const body = root[1],
    item = /\s*<Item\s+([^<>]{1,2048})>([^<>]*)<\/Item>/gy;
  const attr = /\s*([a-zA-Z_][\w.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy,
    seen = new Set();
  for (let p = 0; p < body.length; ) {
    item.lastIndex = p;
    const found = item.exec(body);
    if (!found) throw Error('Unsupported GDAL metadata item.');
    p = item.lastIndex;
    const fields = new Map(),
      attrs = found[1].trim();
    for (let j = 0; j < attrs.length; ) {
      attr.lastIndex = j;
      const a = attr.exec(attrs);
      if (!a) throw Error('Invalid GDAL metadata attribute.');
      const v = a[2] ?? a[3];
      if (fields.has(a[1]) || v.includes('&'))
        throw Error('Unsupported GDAL metadata attribute encoding.');
      fields.set(a[1], v);
      j = attr.lastIndex;
    }
    const role = (fields.get('role') ?? '').toLowerCase();
    if (!role && ['scale','offset','unittype'].includes((fields.get('name') ?? '').toLowerCase())) {
      throw Error('Physical GDAL metadata requires an explicit band role.');
    }
    if (!['scale', 'offset', 'unittype'].includes(role)) continue;
    if ((fields.get('sample') ?? '0') !== '0' || seen.has(role))
      throw Error('Ambiguous GDAL scale, offset or unit.');
    seen.add(role);
    const value = found[2].trim();
    if (role === 'unittype') {
      if (!['', 'm', 'metre', 'meter', 'metres', 'meters'].includes(value.toLowerCase()))
        throw Error('Vertical sample units must be metres.');
    } else {
      const n = Number(value);
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) || !Number.isFinite(n))
        throw Error('Invalid GDAL band scale or offset.');
      if (role === 'scale') scale = n;
      else offset = n;
    }
  }
  return { scale, offset };
}
export async function readGeoTIFF(input) {
  const t = directory(input),
    cols = t.one(256),
    rows = t.one(257);
  checkDims(cols, rows);
  const bits = t.one(258, 1),
    fmt = t.one(339, 1),
    compression = t.one(259, 1),
    predictor = t.one(317, 1);
  if (
    t.one(277, 1) !== 1 ||
    t.one(262) !== 1 ||
    t.one(274, 1) !== 1 ||
    t.one(284, 1) !== 1 ||
    t.one(266, 1) !== 1 ||
    t.tags.has(330) ||
    t.tags.has(338) ||
    t.one(254, 0) !== 0
  )
    throw Error('Expected a single north-up grayscale band without masks or overviews.');
  if (!(([1, 2].includes(fmt) && [8, 16, 32].includes(bits)) || (fmt === 3 && [32, 64].includes(bits))))
    throw Error('Unsupported TIFF sample format or depth.');
  if (![1, 8, 32946].includes(compression) || !(predictor === 1 || (predictor === 2 && fmt !== 3)))
    throw Error('Only uncompressed or Deflate TIFF and integer horizontal prediction are supported.');
  const band = bandTransform(t.ascii(42112));
  const desc = t.ascii(270) ?? '';
  if (/^BasinSketch (?:accumulation|basins)\b/.test(desc))
    throw Error('This TIFF stores counts or outlet IDs; import an elevation layer in metres.');
  const raw = geoKeys(t),
    crs = crsInfo(raw.keys),
    geo = geometry(t, cols, rows, crs.rasterType);
  const marker = t.ascii(42113, 128)?.trim(),
    nan = marker?.toLowerCase() === 'nan';
  let noData = marker === undefined ? null : Number(marker);
  if (
    marker !== undefined &&
    !(nan && fmt === 3) &&
    (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(marker) || !Number.isFinite(noData))
  )
    throw Error('Invalid GDAL NoData value.');
  if (fmt === 3 && bits === 32 && noData !== null && !nan) {
    noData = Math.fround(noData);
    if (!Number.isFinite(noData)) throw Error('NoData exceeds the float32 domain.');
  }
  const bytesPer = bits / 8,
    blocks = imageBlocks(t, cols, rows, bytesPer, compression),
    elevation = new Int32Array(cols * rows),
    mod = 2 ** bits;
  for (const block of blocks) {
    const slice = t.bytes.subarray(block.start, block.start + block.n),
      bytes = compression === 1 ? slice : await inflate(slice, block.length);
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let r = 0; r < Math.min(block.rowsStored, rows - block.y); r++) {
      let prev = 0;
      for (let c = 0; c < Math.min(block.w, cols - block.x); c++) {
        const off = (r * block.w + c) * bytesPer;
        let sample;
        if (fmt === 3) sample = bits === 32 ? v.getFloat32(off, t.le) : v.getFloat64(off, t.le);
        else {
          let value =
            bits === 8 ? v.getUint8(off) : bits === 16 ? v.getUint16(off, t.le) : v.getUint32(off, t.le);
          if (predictor === 2) value = (value + prev) % mod;
          prev = value;
          sample = fmt === 2 && value >= mod / 2 ? value - mod : value;
        }
        const index = (block.y + r) * cols + block.x + c;
        if ((nan && Number.isNaN(sample)) || (noData !== null && sample === noData)) {
          elevation[index] = NODATA;
          continue;
        }
        const metres = sample * band.scale + band.offset;
        const cm = Math.sign(metres) * Math.round(Math.abs(metres) * 100);
        if (!Number.isFinite(cm) || Math.abs(cm) > MAX_ELEVATION_CM)
          throw RangeError(
            'GeoTIFF elevation exceeds the supported centimetre range or needs an explicit NoData marker.',
          );
        elevation[index] = cm;
      }
    }
  }
  return {
    ...geo,
    elevation,
    noDataValue: -10000001,
    noDataText: '-10000001',
    horizontalUnit: crs.epsg ? 'metre' : null,
    geoTIFF: { ...crs, ...raw },
  };
}

function keyTags(grid, layer) {
  const metadata = grid.geoTIFF;
  if (!metadata?.keys?.length && (metadata?.rasterType ?? 1) === 1)
    return { rasterType: 1, dir: null, doubles: [], chars: '' };
  let keys = (metadata?.keys ?? []).filter(
    (k) => layer === 'original' || layer === 'filled' || k.id < 4096 || k.id > 4099,
  );
  if (!keys.some((k) => k.id === 1025))
    keys = [...keys, { id: 1025, kind: 'short', value: [metadata?.rasterType ?? 1] }];
  keys = [...keys].sort((a, b) => a.id - b.id);
  const { rasterType } = crsInfo(keys);
  const dir = [1, 1, metadata?.version ?? 0, keys.length],
    shorts = [],
    doubles = [];
  let chars = '';
  for (const k of keys) {
    if (k.kind === 'ascii') {
      dir.push(k.id, 34737, k.value.length, chars.length);
      chars += k.value;
    } else if (k.kind === 'double') {
      dir.push(k.id, 34736, k.value.length, doubles.length);
      doubles.push(...k.value);
    } else if (k.value.length === 1) dir.push(k.id, 0, 1, k.value[0]);
    else {
      dir.push(k.id, 34735, k.value.length, 4 + keys.length * 4 + shorts.length);
      shorts.push(...k.value);
    }
  }
  return { rasterType, dir: dir.concat(shorts), doubles, chars };
}
/** Produce a classic little-endian TIFF with uncompressed north-first strips. */
export function writeGeoTIFF(grid, analysis = null, layer = 'original') {
  const { cols, rows, cellSize, elevation } = grid;
  checkDims(cols, rows);
  const g = gridGeometry(cols, rows, cellSize, grid.xllCorner, grid.yllCorner, 'corner', 'corner');
  const planes = {
    original: elevation,
    filled: analysis?.filled,
    depth: analysis?.depth,
    accumulation: analysis?.accumulation,
    basins: analysis?.labels,
  };
  if (
    !Object.hasOwn(planes, layer) ||
    !(elevation instanceof Int32Array) ||
    elevation.length !== cols * rows ||
    !(planes[layer] instanceof Int32Array) ||
    planes[layer].length !== elevation.length
  )
    throw Error('A matching grid and layer are required for GeoTIFF export.');
  const integer = layer === 'accumulation' || layer === 'basins',
    bps = integer ? 4 : 8,
    nd = integer ? NODATA : -10000001;
  const stripRows = Math.min(32, rows),
    strips = Math.ceil(rows / stripRows);
  const offsets = Array(strips).fill(0),
    lengths = offsets.map((_, i) => Math.min(stripRows, rows - i * stripRows) * cols * bps);
  const key = keyTags(grid, layer),
    shift = key.rasterType === 2 ? 0.5 : 0;
  const tags = [];
  function add(id, type, values) {
    if (type === 2) values = Array.from(values + '\0', (c) => c.charCodeAt(0));
    tags.push({ id, type, values, bytes: values.length * size[type] });
  }
  add(256, 4, [cols]);
  add(257, 4, [rows]);
  add(258, 3, [bps * 8]);
  add(259, 3, [1]);
  add(262, 3, [1]);
  add(
    270,
    2,
    'BasinSketch ' +
      layer +
      '; ' +
      (integer
        ? layer === 'basins'
          ? 'zero-based row-major outlet index'
          : 'upstream cell count'
        : 'metres'),
  );
  add(273, 4, offsets);
  add(277, 3, [1]);
  add(278, 4, [stripRows]);
  add(279, 4, lengths);
  add(339, 3, [integer ? 2 : 3]);
  add(33550, 12, [cellSize, cellSize, 0]);
  add(33922, 12, [0, 0, 0, g.xllCorner + shift * cellSize, g.yllCorner + (rows - shift) * cellSize, 0]);
  if (key.dir) add(34735, 3, key.dir);
  if (key.doubles.length) add(34736, 12, key.doubles);
  if (key.chars) add(34737, 2, key.chars);
  if (!integer)
    add(
      42112,
      2,
      '<GDALMetadata><Item name="UNITTYPE" sample="0" role="unittype">m</Item></GDALMetadata>',
    );
  add(42113, 2, String(nd));
  tags.sort((a, b) => a.id - b.id);
  const aligned = (n) => Math.ceil(n / 8) * 8;
  let next = 8 + 2 + 12 * tags.length + 4;
  for (const [i, t] of tags.entries()) {
    if (t.bytes <= 4) t.offset = 10 + i * 12 + 8;
    else {
      t.offset = aligned(next);
      next = t.offset + t.bytes;
    }
  }
  let pixels = aligned(next);
  for (let i = 0; i < strips; i++) {
    offsets[i] = pixels;
    pixels += lengths[i];
  }
  const result = new Uint8Array(pixels),
    v = new DataView(result.buffer);
  result.set([73, 73, 42, 0]);
  v.setUint32(4, 8, true);
  v.setUint16(8, tags.length, true);
  for (const [i, t] of tags.entries()) {
    const e = 10 + i * 12;
    v.setUint16(e, t.id, true);
    v.setUint16(e + 2, t.type, true);
    v.setUint32(e + 4, t.values.length, true);
    if (t.bytes > 4) v.setUint32(e + 8, t.offset, true);
    for (const [j, value] of t.values.entries()) {
      const p = t.offset + j * size[t.type];
      if (t.type === 2) v.setUint8(p, value);
      else if (t.type === 3) v.setUint16(p, value, true);
      else if (t.type === 4) v.setUint32(p, value, true);
      else v.setFloat64(p, value, true);
    }
  }
  const values = planes[layer];
  for (let i = 0; i < elevation.length; i++) {
    const p = offsets[0] + i * bps,
      missing = elevation[i] === NODATA,
      value = values[i];
    if (
      !missing &&
      (integer
        ? value < 0 || value > (layer === 'basins' ? elevation.length - 1 : elevation.length)
        : layer === 'depth'
          ? value < 0 || value > 2 * MAX_ELEVATION_CM
          : Math.abs(value) > MAX_ELEVATION_CM)
    )
      throw RangeError('GeoTIFF layer has an out-of-range value.');
    if (integer) v.setInt32(p, missing ? nd : value, true);
    else v.setFloat64(p, missing ? nd : value / 100, true);
  }
  return result;
}
