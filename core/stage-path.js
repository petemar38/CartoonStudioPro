// A walking path on the floor: a polyline through the given points with its corners rounded, measured by arc length.
// Pure maths in stage units (the character is one unit tall); x grows to the right, z toward the viewer.
// Heading is the direction of travel as a yaw in radians: 0 = +z (toward the viewer), positive toward +x.

const heading = (dx, dz) => Math.atan2(dx, dz);

/**
 * @param points  [[x, z], ...] at least one
 * @param options { radius: how far before a corner the rounding starts (units), step: sample spacing (units) }
 * @returns { length, points: sampled polyline, at(s) -> { x, z, heading } }   s is clamped to [0, length]
 */
export function makePath(points, { radius = 0.3, step = 0.02 } = {}) {
  const clean = points.filter((p, i) => i === 0 || Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > 1e-9);
  const sampled = [clean[0].slice()];
  const push = (x, z) => { const last = sampled.at(-1); if (Math.hypot(x - last[0], z - last[1]) > 1e-9) sampled.push([x, z]); };
  for (let i = 1; i < clean.length; i += 1) {
    const a = clean[i - 1]; const b = clean[i]; const c = clean[i + 1];
    if (!c) { push(b[0], b[1]); break; }
    const inLen = Math.hypot(b[0] - a[0], b[1] - a[1]); const outLen = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const t = Math.min(radius, inLen / 2, outLen / 2);
    const p0 = [b[0] + ((a[0] - b[0]) / inLen) * t, b[1] + ((a[1] - b[1]) / inLen) * t];
    const p2 = [b[0] + ((c[0] - b[0]) / outLen) * t, b[1] + ((c[1] - b[1]) / outLen) * t];
    push(p0[0], p0[1]);
    const n = Math.max(2, Math.ceil((2 * t) / step));
    for (let k = 1; k < n; k += 1) {
      const u = k / n;
      push((1 - u) ** 2 * p0[0] + 2 * u * (1 - u) * b[0] + u * u * p2[0], (1 - u) ** 2 * p0[1] + 2 * u * (1 - u) * b[1] + u * u * p2[1]);
    }
  }
  // Even spacing along each straight run so arc length is a smooth function of position.
  const dense = [sampled[0]];
  for (let i = 1; i < sampled.length; i += 1) {
    const [x0, z0] = sampled[i - 1]; const [x1, z1] = sampled[i];
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 1; k <= n; k += 1) dense.push([x0 + ((x1 - x0) * k) / n, z0 + ((z1 - z0) * k) / n]);
  }
  const cumulative = [0];
  for (let i = 1; i < dense.length; i += 1) cumulative.push(cumulative[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const length = cumulative.at(-1);
  const startHeading = dense.length > 1 ? heading(dense[1][0] - dense[0][0], dense[1][1] - dense[0][1]) : 0;

  const at = (s) => {
    if (dense.length === 1) return { x: dense[0][0], z: dense[0][1], heading: 0 };
    const d = Math.min(length, Math.max(0, s));
    let lo = 0; let hi = cumulative.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cumulative[mid] <= d) lo = mid; else hi = mid; }
    const span = cumulative[hi] - cumulative[lo] || 1;
    const u = (d - cumulative[lo]) / span;
    const a = dense[lo]; const b = dense[hi];
    // Heading looks a little ahead so it changes smoothly through a corner.
    const ahead = Math.min(length, d + 0.12); const behind = Math.max(0, d - 0.12);
    const hA = pointAt(ahead); const hB = pointAt(behind);
    return { x: a[0] + (b[0] - a[0]) * u, z: a[1] + (b[1] - a[1]) * u, heading: ahead - behind > 1e-9 ? heading(hA[0] - hB[0], hA[1] - hB[1]) : startHeading };
  };
  const pointAt = (s) => {
    let lo = 0; let hi = cumulative.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cumulative[mid] <= s) lo = mid; else hi = mid; }
    const span = cumulative[hi] - cumulative[lo] || 1;
    const u = (s - cumulative[lo]) / span;
    return [dense[lo][0] + (dense[hi][0] - dense[lo][0]) * u, dense[lo][1] + (dense[hi][1] - dense[lo][1]) * u];
  };
  return { length, points: dense, at, startHeading };
}
