// Line-of-sight calculation. Bits are packed by row, so each row starts on a new 32-bit word.
export const words = w => (w + 31) >> 5;
export const getBit = (bits, w, c, r) => (bits[r * words(w) + (c >> 5)] >>> (c & 31)) & 1;

const EARTH_RADIUS = 6371000;
export const REFRACTION = 0.13; // usual surveying value; light bends a little towards the ground
export const curveDrop = d => d * d * (1 - REFRACTION) / (2 * EARTH_RADIUS);

// grid: { w, h, cell[] }, surface: heights with the sea at 0.
// tops: ground plus trees, which is the height that can block a view.
// opt: { tower, target, range } in metres.
// Rays go to each edge cell of a square around the tower. Each cell gets its answer
// from the one ray that passes nearest to its centre.
export function viewshed(grid, surface, tops, col, row, opt) {
  const { w, h } = grid, W = words(w), bits = new Uint32Array(W * h);
  const cell = grid.cell[row], eye = surface[row * w + col] + opt.tower;
  const R = Math.max(1, Math.ceil(opt.range / cell)), k2 = curveDrop(1);
  bits[row * W + (col >> 5)] |= 1 << (col & 31);
  for (let dir = 0; dir < 4; dir++) {
    const alongX = dir < 2, sign = dir & 1 ? -1 : 1;
    const room = alongX ? (sign > 0 ? w - 1 - col : col) : (sign > 0 ? h - 1 - row : row);
    const steps = Math.min(R, room);
    for (let k = -R; k <= R; k++) {
      const slope = k / R, stretch = Math.sqrt(1 + slope * slope) * cell;
      let horizon = -Infinity;
      for (let m = 1; m <= steps; m++) {
        const d = m * stretch;
        if (d > opt.range + cell) break;
        const minor = slope * m, lo = Math.floor(minor), t = minor - lo, j = Math.round(minor);
        const c = alongX ? col + sign * m : col + j, r = alongX ? row + j : row + sign * m;
        if (c < 0 || r < 0 || c >= w || r >= h) break;
        const at = r * w + c;
        if (Math.round(j * R / m) === k) {
          const dt = cell * Math.sqrt(m * m + j * j);
          if (dt <= opt.range && (surface[at] + opt.target - k2 * dt * dt - eye) / dt >= horizon) {
            bits[r * W + (c >> 5)] |= 1 << (c & 31);
          }
        }
        // Height of the ground and trees where the ray crosses this grid line, between two cells.
        let top = tops[at];
        if (t > 0) {
          const other = j === lo ? lo + 1 : lo;
          const c2 = alongX ? c : col + other, r2 = alongX ? row + other : r;
          if (c2 >= 0 && r2 >= 0 && c2 < w && r2 < h) {
            const f = Math.abs(minor - j);
            top = tops[at] * (1 - f) + tops[r2 * w + c2] * f;
          }
        }
        const angle = (top - k2 * d * d - eye) / d;
        if (angle > horizon) horizon = angle;
      }
    }
  }
  return bits;
}
