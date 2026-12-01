import { parseASCII } from './grid.mjs';
import { readGeoTIFF } from './geotiff.mjs';

export async function readRasterBytes(input) {
  const b =
    input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (b.byteLength > 96 * 1024 * 1024) throw RangeError('Raster exceeds 96 MiB.');
  if ((b[0] === 73 && b[1] === 73) || (b[0] === 77 && b[1] === 77)) return readGeoTIFF(b);
  return parseASCII(new TextDecoder('utf-8', { fatal: true }).decode(b));
}
export async function readRasterFile(file) {
  if (file.size > 96 * 1024 * 1024) throw RangeError('Raster exceeds 96 MiB.');
  return readRasterBytes(await file.arrayBuffer());
}
