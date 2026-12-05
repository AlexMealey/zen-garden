// Gravel stroke helpers. Strokes are stored compactly (centimetres, ints):
//   rake   { t:'r', w, n, p:[x0,z0,x1,z1,...] }
//   smooth { t:'s', w, p:[...] }
//   ring   { t:'c', w, n, p:[x,z], r }     (one raked circle)
//   dent   { t:'d', w, p:[x,z] }
import { HALF, CATALOG, PLINTH_R } from './layout.js';

const cm = (v) => Math.round(v * 100);

export function rakeStroke(points, w, n) {
  return { t: 'r', w: cm(w), n, p: points.flatMap(([x, z]) => [cm(x), cm(z)]) };
}
export function smoothStroke(points, w) {
  return { t: 's', w: cm(w), p: points.flatMap(([x, z]) => [cm(x), cm(z)]) };
}
export function dentStroke(x, z, r) {
  return { t: 'd', w: cm(r * 2), p: [cm(x), cm(z)] };
}

/** Concentric raked rings around (x,z), starting outside radius r0. */
export function ripples(x, z, r0, w, n, rings) {
  const out = [];
  for (let k = 0; k < rings; k++) out.push({ t: 'c', w: cm(w), n, p: [cm(x), cm(z)], r: cm(r0 + w * (k + 0.5)) });
  return out;
}

export function straightLines(w, n, axis = 'x') {
  const out = [];
  const m = HALF - 0.12;
  for (let c = -m + w / 2; c < m; c += w) {
    out.push(axis === 'x' ? rakeStroke([[-m, c], [m, c]], w, n) : rakeStroke([[c, -m], [c, m]], w, n));
  }
  return out;
}

export function waves(w, n, amp = 0.16, freq = 1.4) {
  const out = [];
  const m = HALF - 0.12;
  for (let c = -m + w / 2; c < m; c += w) {
    const pts = [];
    for (let x = -m; x <= m + 0.001; x += 0.25) pts.push([x, c + Math.sin(x * freq) * amp]);
    out.push(rakeStroke(pts, w, n));
  }
  return out;
}

/** Ripples around every rock-like object and the bonsai plinth. */
export function rockRipples(state, w, n, rings = 3) {
  const out = [];
  for (const o of state.objects) {
    const c = CATALOG[o.type];
    if (c && c.ripple) out.push(...ripples(o.x, o.z, c.radius * (o.s || 1) + 0.05, w, n, rings));
  }
  out.push(...ripples(state.tree.x, state.tree.z, PLINTH_R + 0.08, w, n, rings));
  return out;
}

/** Ramer–Douglas–Peucker simplification of [[x,z],...]. */
export function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, az] = pts[a], [bx, bz] = pts[b];
    const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz) || 1e-9;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][0] - ax) * dz - (pts[i][1] - az) * dx) / L;
      if (d > best) { best = d; bi = i; }
    }
    if (best > tol) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
