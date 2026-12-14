// Pond and stream geometry shared by rendering, koi, gravel, input and the auto camera.
// Pure maths on plain {x, z} data (no three.js), so it is cheap to import anywhere.
import { HALF, PLINTH_R } from './layout.js';

export const LIMITS = { ponds: 4, streams: 4, rMin: 0.6, rMax: 2.2, wMin: 0.2, wMax: 0.8, bends: 6 };
const TAU = Math.PI * 2;

// ---------- ponds ----------

/** Distance from the pond centre to its edge in direction `a` (radians, x = cos a, z = sin a). */
/** Height of a pond's water surface. */
export const WATER_Y = -0.07;

export function pondRadiusAt(p, a) {
  const r = p.r;
  if (p.shape === 'oval') {
    const s = p.stretch || 1.4, b = a - (p.rot || 0);
    const A = r * Math.sqrt(s), B = r / Math.sqrt(s); // same area as the round pond
    return (A * B) / Math.hypot(B * Math.cos(b), A * Math.sin(b));
  }
  if (p.shape === 'organic') {
    const k = p.seed || 1;
    return r * (1 + 0.11 * Math.sin(2 * a + k * 1.7) + 0.07 * Math.sin(3 * a + k * 2.9) + 0.04 * Math.sin(5 * a + k * 0.6));
  }
  return r;
}

export function pondMaxR(p) {
  let m = 0;
  for (let i = 0; i < 64; i++) m = Math.max(m, pondRadiusAt(p, (i / 64) * TAU));
  return m;
}

/** World-space outline points [[x, z], ...], counter-clockwise in (x, z). */
export function pondOutline(p, n = 48, scale = 1) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU, r = pondRadiusAt(p, a) * scale;
    out.push([p.x + Math.cos(a) * r, p.z + Math.sin(a) * r]);
  }
  return out;
}

export function inPond(p, x, z, pad = 0) {
  const dx = x - p.x, dz = z - p.z;
  return Math.hypot(dx, dz) < pondRadiusAt(p, Math.atan2(dz, dx)) + pad;
}
export const pondAt = (water, x, z, pad = 0) => (water?.ponds || []).find((p) => inPond(p, x, z, pad)) || null;
export const inAnyPond = (water, x, z, pad = 0) => !!pondAt(water, x, z, pad);

/** Move a point just outside any pond it is inside. */
export function pushOutOfPonds(water, x, z, pad = 0) {
  for (const p of water?.ponds || []) {
    if (!inPond(p, x, z, pad)) continue;
    const a = Math.atan2(z - p.z, x - p.x), d = pondRadiusAt(p, a) + pad + 0.01;
    x = p.x + Math.cos(a) * d; z = p.z + Math.sin(a) * d;
  }
  return [x, z];
}

/** Keep a pond inside the walls and clear of the other ponds and the tree's plinth (mutates p). */
export function settlePond(water, p, tree = null) {
  for (let it = 0; it < 4; it++) {
    const mr = pondMaxR(p);
    for (const q of water.ponds) {
      if (q === p) continue;
      const need = mr + pondMaxR(q) + 0.25;
      let dx = p.x - q.x, dz = p.z - q.z, d = Math.hypot(dx, dz);
      if (d >= need) continue;
      if (d < 1e-3) { dx = 1; dz = 0; d = 1; }
      p.x = q.x + (dx / d) * need; p.z = q.z + (dz / d) * need;
    }
    if (tree) {
      const need = mr + PLINTH_R + 0.35;
      let dx = p.x - tree.x, dz = p.z - tree.z, d = Math.hypot(dx, dz);
      if (d < need) { if (d < 1e-3) { dx = 1; dz = 0; d = 1; } p.x = tree.x + (dx / d) * need; p.z = tree.z + (dz / d) * need; }
    }
    const lim = Math.max(0, HALF - 0.3 - mr);
    p.x = Math.max(-lim, Math.min(lim, p.x));
    p.z = Math.max(-lim, Math.min(lim, p.z));
  }
  p.x = Math.round(p.x * 100) / 100; p.z = Math.round(p.z * 100) / 100;
  return p;
}

// ---------- streams ----------

/** The pond a stream flows into: its chosen pond, else the nearest one; null when there are none. */
export function streamTarget(water, st) {
  const ponds = water?.ponds || [];
  if (!ponds.length) return null;
  if (st.pond !== 'auto' && st.pond != null) {
    const p = ponds.find((q) => q.id === st.pond);
    if (p) return p;
  }
  const last = st.pts.length ? st.pts[st.pts.length - 1] : st.src;
  let best = null, bd = Infinity;
  for (const p of ponds) {
    const d = Math.hypot(last[0] - p.x, last[1] - p.z) - pondMaxR(p);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}

// Catmull-Rom (centripetal) through control points, sampled densely.
function spline(P, perSeg = 16) {
  if (P.length < 2) return P.slice();
  const pts = [P[0], ...P, P[P.length - 1]];
  const out = [];
  const knot = (a, b) => Math.max(1e-4, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
  for (let i = 1; i < pts.length - 2; i++) {
    const p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2];
    const t0 = 0, t1 = t0 + knot(p0, p1), t2 = t1 + knot(p1, p2), t3 = t2 + knot(p2, p3);
    for (let s = 0; s < perSeg; s++) {
      const t = t1 + ((t2 - t1) * s) / perSeg;
      const lerp = (a, b, ta, tb) => {
        const k = tb - ta < 1e-6 ? 0 : (t - ta) / (tb - ta);
        return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
      };
      const A1 = lerp(p0, p1, t0, t1), A2 = lerp(p1, p2, t1, t2), A3 = lerp(p2, p3, t2, t3);
      const B1 = lerp(A1, A2, t0, t2), B2 = lerp(A2, A3, t1, t3);
      out.push(lerp(B1, B2, t1, t2));
    }
  }
  out.push(P[P.length - 1]);
  return out;
}

/**
 * The stream's centre line: src -> bend points -> the edge of its pond (or, with no pond, ending
 * at the last bend point where a small pool sits). Returns n+1 evenly spaced points with unit
 * tangents, plus the target pond and whether it ends in a pool.
 */
export function streamPath(water, st, n = 70) {
  const target = streamTarget(water, st);
  const ctrl = [st.src, ...st.pts];
  if (target) {
    const L = ctrl[ctrl.length - 1];
    const a = Math.atan2(L[1] - target.z, L[0] - target.x);
    const r = pondRadiusAt(target, a) + 0.02;
    ctrl.push([target.x + Math.cos(a) * r, target.z + Math.sin(a) * r]);
  }
  const dense = spline(ctrl);
  const cum = [0];
  for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const len = cum[cum.length - 1] || 1e-3;
  let pts = [];
  for (let i = 0, j = 0; i <= n; i++) {
    const s = (i / n) * len;
    while (j < dense.length - 2 && cum[j + 1] < s) j++;
    const k = (s - cum[j]) / Math.max(1e-6, cum[j + 1] - cum[j]);
    const a = dense[j], b = dense[Math.min(j + 1, dense.length - 1)];
    pts.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]);
  }
  const tangents = (P) => P.map((_, i) => {
    const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
    const tx = b[0] - a[0], tz = b[1] - a[1], l = Math.hypot(tx, tz) || 1;
    return [tx / l, tz / l];
  });
  let tan = tangents(pts);
  if (st.meander > 0.001) {
    // sideways wiggle, faded to nothing at both ends so the source and mouth stay put
    pts = pts.map((p, i) => {
      const u = i / n, off = st.meander * 0.38 * Math.sin(Math.PI * u) * Math.sin((u * len * TAU) / 1.7);
      return [p[0] - tan[i][1] * off, p[1] + tan[i][0] * off];
    });
    tan = tangents(pts);
  }
  return { pts, tan, len, target, pool: !target };
}

/** Closest point on any stream centre line to (x, z). */
export function nearestOnStream(water, x, z) {
  let best = null;
  for (const st of water?.streams || []) {
    const { pts, tan } = streamPath(water, st, 60);
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const vx = b[0] - a[0], vz = b[1] - a[1], L2 = vx * vx + vz * vz || 1e-9;
      const k = Math.max(0, Math.min(1, ((x - a[0]) * vx + (z - a[1]) * vz) / L2));
      const px = a[0] + vx * k, pz = a[1] + vz * k, d = Math.hypot(x - px, z - pz);
      if (!best || d < best.dist) best = { stream: st, point: [px, pz], tangent: tan[i], dist: d, u: (i + k) / (pts.length - 1) };
    }
  }
  return best;
}

// ---------- bridges ----------

/** Where a bridge dropped at (x, z) should sit to cross the water, or null to leave it as is. */
export function bridgeSnap(water, x, z) {
  const s = nearestOnStream(water, x, z);
  if (s && s.dist < 0.6 && s.u > 0.06 && s.u < 0.94) {
    const bed = s.stream.w * 1.4;
    return { x: s.point[0], z: s.point[1], // the bridge runs along its local x; turn it across the flow
      r: -Math.atan2(s.tangent[0], -s.tangent[1]), len: Math.min(3.2, Math.max(1, bed + 0.5)) };
  }
  const p = pondAt(water, x, z, 0.2);
  if (p) {
    // lie along the chord through the drop point, perpendicular to the radius
    const a = Math.atan2(z - p.z, x - p.x), d = Math.min(Math.hypot(x - p.x, z - p.z), pondRadiusAt(p, a) * 0.85);
    const ca = a + Math.PI / 2;
    const half = (pondRadiusAt(p, ca) + pondRadiusAt(p, ca + Math.PI)) / 2;
    const chord = 2 * Math.sqrt(Math.max(0, half * half - d * d));
    if (chord + 0.3 <= 3.2) {
      const cx = p.x + Math.cos(a) * d, cz = p.z + Math.sin(a) * d;
      return { x: cx, z: cz, r: -ca, len: Math.max(1, chord + 0.3) };
    }
  }
  return null;
}

// ---------- defaults & migration ----------

export function defaultWater(old = {}) {
  return {
    flow: old.flow ?? 1,
    nextId: 3,
    ponds: [{ id: 1, x: 2.3, z: 2.15, r: 1.35, shape: 'round', stretch: 1.4, rot: 0, seed: 1,
      koi: old.koi ?? 6, koiStyle: old.koiStyle || 'mixed', lilies: old.lilies ?? 5, lotus: old.lotus ?? true }],
    streams: [{ id: 2, src: [4.45, -4.35], pts: [[3.55, -3.15], [4.05, -1.85], [3.2, -0.6]], w: 0.44, meander: 0, pond: 'auto' }],
  };
}
export const newPond = (id, x, z) => ({ id, x, z, r: 1.0, shape: 'round', stretch: 1.4, rot: 0, seed: 1 + Math.floor(Math.random() * 40), koi: 4, koiStyle: 'mixed', lilies: 3, lotus: true });
