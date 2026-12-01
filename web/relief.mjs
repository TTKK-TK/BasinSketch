import { NODATA } from './kernel.mjs';

const colors = [
  [46, 85, 90],
  [75, 128, 112],
  [138, 165, 125],
  [201, 190, 136],
  [175, 149, 111],
  [232, 216, 184],
  [248, 243, 221],
];
function tint(value, light) {
  const t = Math.max(0, Math.min(1, value)) * (colors.length - 1),
    lo = Math.floor(t),
    hi = Math.min(colors.length - 1, lo + 1),
    f = t - lo;
  return (
    'rgb(' +
    colors[lo]
      .map((v, i) => Math.max(0, Math.min(255, Math.round(((1 - f) * v + f * colors[hi][i]) * light))))
      .join(',') +
    ')'
  );
}
const coordinates = (n, step) => {
  const marks = [];
  for (let i = 0; i < n; i += step) marks.push(i);
  if (marks.at(-1) !== n - 1) marks.push(n - 1);
  return marks;
};

/** Prepare a display-only mesh. Never bridge a missing-data hole when sampling down. */
export function makeMesh(grid) {
  const { cols, rows, elevation } = grid;
  const stride = Math.max(1, Math.ceil(Math.max(cols / 100, rows / 80)));
  const xs = coordinates(cols, stride),
    ys = coordinates(rows, stride);
  let min = Infinity,
    max = -Infinity;
  const missing = new Uint32Array((rows + 1) * (cols + 1)),
    pitch = cols + 1;
  for (let y = 0; y < rows; y++) {
    let count = 0;
    for (let x = 0; x < cols; x++) {
      const z = elevation[y * cols + x];
      if (z === NODATA) count++;
      else {
        min = Math.min(min, z);
        max = Math.max(max, z);
      }
      missing[(y + 1) * pitch + x + 1] = missing[y * pitch + x + 1] + count;
    }
  }
  const points = [];
  for (const y of ys)
    for (const x of xs) {
      const z = elevation[y * cols + x];
      points.push({
        x: x - (cols - 1) / 2,
        y: y - (rows - 1) / 2,
        z: z === NODATA ? 0 : (z - min) / Math.max(1, max - min),
      });
    }
  const faces = [];
  for (let r = 0; r < ys.length - 1; r++)
    for (let c = 0; c < xs.length - 1; c++) {
      const left = xs[c],
        right = xs[c + 1] + 1,
        top = ys[r],
        bottom = ys[r + 1] + 1;
      if (
        missing[bottom * pitch + right] -
        missing[top * pitch + right] -
        missing[bottom * pitch + left] +
        missing[top * pitch + left]
      )
        continue;
      const a = r * xs.length + c,
        b = a + 1,
        d = a + xs.length,
        cc = d + 1;
      faces.push([a, b, cc], [a, cc, d]);
    }
  return { points, faces, span: Math.max(cols, rows), min, max };
}
export function drawRelief(canvas, mesh, { angle = -35, exaggeration = 1 } = {}) {
  const box = canvas.getBoundingClientRect(),
    w = box.width,
    h = box.height;
  if (!w || !h) return;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.fillStyle = '#e6e8da';
  ctx.fillRect(0, 0, w, h);
  if (!mesh?.faces.length) {
    ctx.fillStyle = '#435548';
    ctx.fillText('此栅格没有可绘制的地形面。', 15, 25);
    return;
  }
  const rad = (angle * Math.PI) / 180,
    co = Math.cos(rad),
    si = Math.sin(rad),
    scaleZ = mesh.span * 0.24 * exaggeration;
  let xmin = Infinity,
    xmax = -Infinity,
    ymin = Infinity,
    ymax = -Infinity;
  const ps = mesh.points.map((p) => {
    const x = p.x * co + p.y * si,
      depth = -p.x * si + p.y * co,
      y = depth * 0.54 - p.z * scaleZ;
    xmin = Math.min(xmin, x);
    xmax = Math.max(xmax, x);
    ymin = Math.min(ymin, y);
    ymax = Math.max(ymax, y);
    return { x, y, depth, z: p.z };
  });
  const scale = Math.min((w - 30) / Math.max(1, xmax - xmin), (h - 26) / Math.max(1, ymax - ymin));
  const ox = (w - (xmax - xmin) * scale) / 2 - xmin * scale,
    oy = (h - (ymax - ymin) * scale) / 2 - ymin * scale;
  const ordered = mesh.faces
    .map((face) => ({ face, depth: face.reduce((n, i) => n + ps[i].depth, 0) }))
    .sort((a, b) => a.depth - b.depth);
  ctx.lineWidth = 0.55;
  for (const { face } of ordered) {
    const [a, b, c] = face.map((i) => ps[i]);
    const pa = mesh.points[face[0]],
      pb = mesh.points[face[1]],
      pc = mesh.points[face[2]];
    const x1 = pb.x - pa.x,
      y1 = pb.y - pa.y,
      z1 = (pb.z - pa.z) * scaleZ;
    const x2 = pc.x - pa.x,
      y2 = pc.y - pa.y,
      z2 = (pc.z - pa.z) * scaleZ;
    const nx = y1 * z2 - z1 * y2,
      ny = z1 * x2 - x1 * z2,
      nz = x1 * y2 - y1 * x2;
    const normal = Math.max(0.0001, Math.hypot(nx, ny, nz));
    const light =
      0.76 + 0.35 * Math.max(-0.5, Math.min(1, (-0.45 * nx - 0.6 * ny + 0.66 * nz) / normal));
    ctx.fillStyle = ctx.strokeStyle = tint((a.z + b.z + c.z) / 3, light);
    ctx.beginPath();
    ctx.moveTo(ox + a.x * scale, oy + a.y * scale);
    ctx.lineTo(ox + b.x * scale, oy + b.y * scale);
    ctx.lineTo(ox + c.x * scale, oy + c.y * scale);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}
