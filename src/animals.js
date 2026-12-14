// Low-poly pandas that live in the garden.
//
// Each animal is a small rig of pivots (body, neck, head, two-part legs and, for the red panda, a
// tail chain) built from flat-shaded, vertex-coloured shapes. A behaviour routine (a generator,
// resumed once per frame with dt) moves the animal and writes a target pose; the rig eases toward
// that pose, so every change of activity blends without extra work.
//
// What they do follows the research notes in the README: giant pandas spend 10–14 hours a day
// eating bamboo sitting up and sleep most of the rest; red pandas are most active at dawn and dusk,
// rest in trees, curl up with the tail over the face in the cold, sprawl out when it is warm, groom
// after waking or eating, climb down head first and rear up on their hind legs when startled.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';
import { HALF, SPECIES, footprint } from './layout.js';
import { pushOutOfPonds, pondRadiusAt } from './waterlayout.js';
import { mulberry32, rngFor, range, clamp } from './util.js';

const TAU = Math.PI * 2;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const rand = (a, b) => a + Math.random() * (b - a);
const ease = (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
/** Bell curve around an hour of the day (wraps at midnight). */
const around = (h, c, w) => { const d = Math.min(Math.abs(h - c), 24 - Math.abs(h - c)); return Math.exp(-(d * d) / (2 * w * w)); };

// ---------- body plans (metres, true scale) ----------
// hipH: height of the hip pivot when standing · L: hip to shoulder · fUp/fLo, hUp/hLo: leg segments
// neck/head: pivot offsets · reach: hip to nose (used when climbing down head first)
const DIMS = {
  giantPanda: {
    k: 0.85, spineZ: 0.3, hipH: 0.47, L: 0.58, legX: 0.18, fY: -0.02, hY: -0.04, fUp: 0.22, fLo: 0.2, hUp: 0.22, hLo: 0.19,
    bodyR: 0.3, neck: [0, 0.12, 0.84], head: [0, 0.02, 0.15], neckX: 0.32, headX: 0.02, toeIn: 0.22,
    stride: 0.62, speed: 0.3, turn: 1.5, radius: 0.5, amp: 0.36, knee: 0.55, sway: 0.15, roll: 0.05, bob: 0.012,
    sitPitch: -1.2, sitHip: 0.4, sitNeck: 1.1, lieHip: 0.27, sideHip: 0.31, ballHip: 0.36,
    eat: { upper: -1.75, lower: -1.35, splay: -0.32, neck: 0.42, head: 0.18 },
  },
  redPanda: {
    // stocky, with a big head and forelegs a little shorter than the hind legs, turned in (the waddle)
    k: 0.9, spineZ: 0.1, hipH: 0.19, L: 0.2, legX: 0.064, fY: -0.012, hY: -0.02, fUp: 0.085, fLo: 0.07, hUp: 0.095, hLo: 0.075,
    bodyR: 0.108, neck: [0, 0.05, 0.285], head: [0, 0.035, 0.07], neckX: -0.12, headX: 0.12, toeIn: 0.16,
    stride: 0.24, speed: 0.27, turn: 3.2, radius: 0.22, amp: 0.5, knee: 0.75, sway: 0.03, roll: 0.03, bob: 0.008,
    sitPitch: -1.05, sitHip: 0.155, sitNeck: 0.95, lieHip: 0.095, sideHip: 0.1, rearHip: 0.27,
    tailBase: [0, 0.05, -0.115], tailSeg: 0.068, tailX: -0.15, tailLift: 0.05, reach: 0.46,
    eat: { upper: -1.65, lower: -1.25, splay: -0.3, neck: 0.3, head: 0.25 },
  },
};

// Each species is modelled at full size and drawn scaled by k; these lengths are used in the
// world (walking, steering, climbing), so they are scaled here once.
for (const d of Object.values(DIMS)) for (const key of ['stride', 'speed', 'radius', 'reach']) if (d[key]) d[key] *= d.k;

const KEYS = ['hipY', 'pitch', 'roll', 'flip', 'flipY', 'spineX', 'spineY', 'neckX', 'neckY', 'headX', 'headY', 'headZ',
  'flA', 'flB', 'flZ', 'frA', 'frB', 'frZ', 'hlA', 'hlB', 'hlZ', 'hrA', 'hrB', 'hrZ',
  'tailX', 'tailY', 'tailCurl', 'tailLift', 'rootX'];

// ---------- geometry helpers ----------
const tmpC = new THREE.Color();
/** Non-indexed copy of `geo` with one colour per face (a colour or a function of the face centre). */
function paint(geo, color, seed = 1, jitter = 0.07) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g.attributes.uv) g.deleteAttribute('uv');
  const p = g.attributes.position, col = new Float32Array(p.count * 3), rng = mulberry32(seed);
  const fn = typeof color === 'function' ? color : () => color;
  for (let i = 0; i < p.count; i += 3) {
    const cx = (p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3;
    const cy = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3;
    const cz = (p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3;
    tmpC.set(fn(cx, cy, cz));
    const k = 1 - jitter / 2 + rng() * jitter;
    for (let j = 0; j < 3; j++) { col[(i + j) * 3] = tmpC.r * k; col[(i + j) * 3 + 1] = tmpC.g * k; col[(i + j) * 3 + 2] = tmpC.b * k; }
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
const ell = (rx, ry, rz, d = 1) => new THREE.IcosahedronGeometry(1, d).scale(rx, ry, rz);
/** A limb segment hanging down from its pivot. */
const limb = (r0, r1, len, seg = 6) => new THREE.CylinderGeometry(r0, r1, len, seg, 1).translate(0, -len / 2, 0);
const at = (g, x, y, z) => g.translate(x, y, z);
/** Add `k - 1` rings between each pair, on a smooth (Catmull-Rom) curve through the originals. */
function smoothRings(rings, k = 2) {
  const out = [];
  const at = (i) => rings[Math.max(0, Math.min(rings.length - 1, i))];
  for (let i = 0; i < rings.length - 1; i++) {
    for (let s = 0; s < k; s++) {
      const t = s / k, t2 = t * t, t3 = t2 * t;
      const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
      out.push(p1.map((_, c) => {
        const v = 0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t3);
        return c === 1 || c === 2 ? Math.max(0.005, v) : v; // radii stay positive; z and height as they come
      }));
    }
  }
  out.push(rings[rings.length - 1]);
  return out;
}

/** Wrap a colour function so it sees the middle of the loft facet a triangle belongs to, not the
 * triangle's own centre: both halves of each quad then match, and colour edges stay clean. */
function byFacet(rings, sides, fn) {
  const step = (Math.PI * 2) / sides;
  return (x, y, z) => {
    let j = 0;
    while (j < rings.length - 2 && z > rings[j + 1][0]) j++;   // rings run in increasing z
    const zm = (rings[j][0] + rings[j + 1][0]) / 2, off = (rings[j][3] + rings[j + 1][3]) / 2;
    const r = Math.hypot(x, y - off), am = (Math.floor((Math.atan2(y - off, x) - step / 2) / step) + 1) * step;
    return fn(Math.cos(am) * r, Math.sin(am) * r + off, zm);
  };
}

/**
 * A faceted tube along z through rings [z, rx, ry, yOffset] with `sides` flat sides and closed
 * ends: one continuous low-poly shape instead of a row of round blobs.
 */
function loft(rings, sides = 7, twist = Math.PI / sides) {
  const pos = [];
  const pt = (r, i) => { const a = (i / sides) * Math.PI * 2 + twist; return [Math.cos(a) * r[1], r[3] + Math.sin(a) * r[2], r[0]]; };
  for (let j = 0; j < rings.length - 1; j++) {
    for (let i = 0; i < sides; i++) {
      const a = pt(rings[j], i), b = pt(rings[j], i + 1), c = pt(rings[j + 1], i), e = pt(rings[j + 1], i + 1);
      pos.push(...a, ...c, ...b, ...b, ...c, ...e);
    }
  }
  for (const [r, flip] of [[rings[0], true], [rings[rings.length - 1], false]]) { // end caps
    const c = [0, r[3], r[0]];
    for (let i = 0; i < sides; i++) {
      const a = pt(r, i), b = pt(r, i + 1);
      pos.push(...c, ...(flip ? b : a), ...(flip ? a : b));
    }
  }
  // wind every face outward (seen from the middle of the shape), whichever way the rings run
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < pos.length; i += 3) { cx += pos[i]; cy += pos[i + 1]; cz += pos[i + 2]; }
  const nv = pos.length / 3;
  cx /= nv; cy /= nv; cz /= nv;
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), N = new THREE.Vector3(), T = new THREE.Vector3();
  for (let i = 0; i < pos.length; i += 9) {
    A.fromArray(pos, i); B.fromArray(pos, i + 3); C.fromArray(pos, i + 6);
    N.subVectors(B, A).cross(T.subVectors(C, A));
    T.set((A.x + B.x + C.x) / 3 - cx, (A.y + B.y + C.y) / 3 - cy, (A.z + B.z + C.z) / 3 - cz);
    if (N.dot(T) < 0) for (let k = 0; k < 3; k++) { const t = pos[i + 3 + k]; pos[i + 3 + k] = pos[i + 6 + k]; pos[i + 6 + k] = t; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

// ---------- rigs ----------
function makeRig(type, mat) {
  const d = DIMS[type];
  const mesh = (parts) => {
    const m = new THREE.Mesh(mergeGeometries(parts), mat);
    m.receiveShadow = true;
    return m;
  };
  const root = new THREE.Group();
  root.rotation.order = 'YXZ';
  const flipG = new THREE.Group();            // somersaults turn around the middle of the body
  flipG.position.z = d.L / 2;
  root.add(flipG);
  const body = new THREE.Group();             // pivot at the hips, on the body's centre line
  body.position.z = -d.L / 2;
  flipG.add(body);
  const chest = new THREE.Group();            // front half of the body: bends at the middle of the back
  chest.position.z = d.spineZ;
  body.add(chest);
  const neck = new THREE.Group();
  neck.position.set(d.neck[0], d.neck[1], d.neck[2] - d.spineZ);
  chest.add(neck);
  const head = new THREE.Group();
  head.position.set(...d.head);
  neck.add(head);
  const legs = {};
  for (const [name, front, side] of [['fl', 1, 1], ['fr', 1, -1], ['hl', 0, 1], ['hr', 0, -1]]) {
    const up = new THREE.Group();
    up.position.set(side * d.legX, front ? d.fY : d.hY, front ? d.L - d.spineZ : 0);
    (front ? chest : body).add(up);
    const lo = new THREE.Group();
    lo.position.y = -(front ? d.fUp : d.hUp);
    lo.rotation.y = front ? side * d.toeIn : 0; // giant pandas walk pigeon-toed
    up.add(lo);
    legs[name] = { up, lo, side };
  }
  root.scale.setScalar(d.k);
  const rig = { root, flipG, body, chest, neck, head, legs, tail: [], prop: new THREE.Group() };
  (type === 'giantPanda' ? buildGiant : buildRed)(rig, d, mesh);
  rig.prop.visible = false;
  return rig;
}

// Giant panda, chunky and faceted: one continuous body with the massive shoulders and smaller back
// end of a real panda, the black saddle running from the forelegs over the shoulders and narrowing
// across the back, black hind legs up to the hips, drooping teardrop eye patches, fluffy cheeks
// and ears, and a white stub of a tail.
function buildGiant(rig, d, mesh) {
  const W = '#efede5', B = '#211f1e', CREAM = '#e4ddcc';
  const spike = (r, h, sides = 4) => new THREE.ConeGeometry(r, h, sides).translate(0, h / 2, 0);
  // Colour whole facets (not single triangles) so the markings have clean, blocky edges.
  // softly faceted: 16 sides, with the outline rings smoothed into a rounded curve
  const RINGS = smoothRings([[-0.375, 0.08, 0.08, 0.04], [-0.33, 0.2, 0.19, 0.025], [-0.2, 0.28, 0.26, 0.005], [0.04, 0.3, 0.28, 0], [0.26, 0.335, 0.31, 0.025], [0.46, 0.36, 0.335, 0.045], [0.66, 0.35, 0.325, 0.055], [0.83, 0.285, 0.275, 0.07], [0.935, 0.14, 0.15, 0.09]], 2);
  const SIDES = 16, step = (Math.PI * 2) / SIDES;
  const coat = (x, y, z) => {
    let j = 0;
    while (j < RINGS.length - 2 && z > RINGS[j + 1][0]) j++;
    const zm = (RINGS[j][0] + RINGS[j + 1][0]) / 2;               // middle of this facet along the body
    const a = Math.atan2(y - RINGS[j][3], x), side = Math.floor((a - step / 2) / step);
    const am = (side + 1) * step, up = Math.sin(am), sx = Math.abs(Math.cos(am)); // middle of this facet round the body
    // the saddle: narrow over the spine, widening smoothly down the sides into the forelegs and chest
    const half = 0.06 + 0.15 * (1 - up) / 2, mid = 0.56 + 0.1 * (1 - up) / 2;
    if (Math.abs(zm - mid) < half) return B;
    if (zm > 0.75 && up < -0.45) return B;                          // chest between the forelegs
    if (zm < 0.05 && zm > -0.28 && up < 0.15 && sx > 0.35) return B; // hind legs black up to the hips
    return W;
  };
  rig.body.add(mesh([
    paint(loft(RINGS, SIDES), coat, 1, 0.05),
    paint(spike(0.06, 0.09).rotateX(-Math.PI / 2 - 0.5).translate(0, 0.12, -0.33), W, 2, 0.04), // stub tail
  ]));
  rig.neck.add(mesh([paint(loft(smoothRings([[-0.06, 0.23, 0.23, 0], [0.07, 0.215, 0.215, 0.01], [0.16, 0.18, 0.18, 0.02]], 2), 16), W, 3, 0.04)]));
  // head: round face, short cream muzzle
  const face = (x, y, z) => (z > 0.19 ? CREAM : W);
  const two = (fn) => [fn(1), fn(-1)];
  const patch = (s) => paint(ell(0.058, 0.108, 0.034).rotateZ(s * 0.68).rotateY(s * 0.42).translate(s * 0.09, -0.014, 0.17), B, 7, 0.04); // drooping teardrop
  const ear = (s) => mergeGeometries([
    paint(ell(0.078, 0.074, 0.042), B, 8, 0.05),
    ...[-0.5, 0.5].map((a, i) => paint(spike(0.03, 0.028, 3).rotateZ(a).translate(Math.sin(-a) * 0.062, Math.cos(a) * 0.062, 0), B, 9 + i, 0)), // soft tufts on the rim
  ]).rotateZ(-s * 0.3).translate(s * 0.15, 0.165, -0.035);
  const cheek = (s) => paint(spike(0.04, 0.075, 4).rotateZ(s * (Math.PI / 2 + 0.5)).rotateY(-s * 0.25).translate(s * 0.215, -0.075, 0.05), W, 12, 0.04);
  const octa = (rx, ry, rz) => new THREE.OctahedronGeometry(1, 0).scale(rx, ry, rz);
  rig.head.add(mesh([
    paint(loft(smoothRings([[-0.155, 0.08, 0.08, 0.02], [-0.11, 0.18, 0.165, 0.02], [0.0, 0.235, 0.205, 0.0], [0.1, 0.222, 0.185, -0.01], [0.17, 0.165, 0.135, -0.03], [0.21, 0.1, 0.082, -0.05], [0.25, 0.075, 0.062, -0.058], [0.278, 0.03, 0.026, -0.06]], 2), 16), face, 5, 0.04),
    paint(at(octa(0.036, 0.022, 0.02), 0, -0.036, 0.276), B, 6, 0),                 // nose
    ...two(patch),
    ...two((s) => paint(at(octa(0.016, 0.016, 0.01), s * 0.078, 0.012, 0.205), '#f4f0e6', 13, 0)), // eye glints
    ...two(cheek), ...two(ear),
  ]));
  rig.head.scale.setScalar(1.1); // a big round head
  for (const k of ['fl', 'fr', 'hl', 'hr']) {
    const L = rig.legs[k], front = k[0] === 'f';
    const up = front ? d.fUp : d.hUp, lo = front ? d.fLo : d.hLo;
    L.up.add(mesh([paint(new THREE.CylinderGeometry(front ? 0.105 : 0.125, front ? 0.09 : 0.1, up + 0.04, 10, 1, true).translate(0, -up / 2 + 0.02, 0), B, 10, 0.05)]));
    L.lo.add(mesh([
      paint(new THREE.CylinderGeometry(0.09, 0.082, lo, 10, 1, true).translate(0, -lo / 2, 0), B, 11, 0.04),
      paint(at(ell(0.095, 0.048, front ? 0.115 : 0.125, 1), 0, -lo, 0.03), B, 12, 0.04),
    ]));
  }
  // A bamboo stalk held in the right paw while eating, gnawed like a corn cob.
  const parts = [paint(at(new THREE.CylinderGeometry(0.022, 0.024, 0.62, 6), 0, 0.16, 0), '#8fb057', 13)];
  for (const y of [-0.05, 0.12, 0.3]) parts.push(paint(at(new THREE.CylinderGeometry(0.027, 0.027, 0.016, 6), 0, y, 0), '#6c8a3a', 14));
  for (let i = 0; i < 5; i++) {
    parts.push(paint(new THREE.ConeGeometry(0.03, 0.2, 3).rotateZ(1.0 + i * 0.2).rotateY(i * 1.3).translate(0, 0.46 + i * 0.02, 0), '#5f8f3e', 15 + i));
  }
  rig.prop.add(mesh(parts));
  rig.prop.position.set(0, -d.fLo + 0.03, 0.07);
  rig.prop.rotation.set(0.2, 0, 0.55);
  rig.legs.fr.lo.add(rig.prop);
}

// Red panda in a minimal "folded paper" style: a few bold flat planes with a ridge along the back,
// sharp folded points for the fur (cheek ruffs, ear tufts, a jagged bushy tail) and warm, slightly
// muted colours that sit with the gravel and moss.
function buildRed(rig, d, mesh) {
  const RUST = '#a9492a', DEEP = '#7c3520', BUFF = '#d1a573', DARK = '#2f231e', WHITE = '#efe8dc';
  const spike = (r, h, sides = 3) => new THREE.ConeGeometry(r, h, sides).translate(0, h / 2, 0); // a fold pointing up +y
  const coat = (x, y) => (y < -0.04 ? DARK : RUST);                    // dark belly, russet back
  const z0 = d.spineZ;
  // body: two softly faceted halves (12 sides, smoothed outline) that overlap at the spine joint
  const lofted = (rings, sides, fn, seed) => paint(loft(rings, sides), byFacet(rings, sides, fn), seed, 0.04);
  const BODY = smoothRings([[-0.13, 0.035, 0.035, 0.025], [-0.1, 0.09, 0.09, 0.012], [-0.01, 0.114, 0.112, 0], [0.12, 0.108, 0.108, 0.004]], 2);
  const CHEST = smoothRings([[0.08 - z0, 0.108, 0.108, 0.004], [0.2 - z0, 0.104, 0.106, 0.01], [0.27 - z0, 0.085, 0.09, 0.02], [0.315 - z0, 0.04, 0.05, 0.03]], 2);
  const NECK = smoothRings([[-0.03, 0.07, 0.072, -0.004], [0.05, 0.068, 0.07, 0.004], [0.085, 0.058, 0.06, 0.012]], 2);
  rig.body.add(mesh([lofted(BODY, 12, coat, 1)]));
  rig.chest.add(mesh([lofted(CHEST, 12, coat, 2)]));
  rig.neck.add(mesh([lofted(NECK, 12, (x, y) => (y < -0.03 ? DARK : RUST), 3)]));

  // head: big and broad with a short snout; white muzzle and lower cheeks, russet crown
  const face = (x, y, z) => ((z > 0.055 && y < 0.004) || (Math.abs(x) > 0.06 && y < -0.006) ? WHITE : RUST);
  const two = (fn) => [fn(1), fn(-1)];
  const ear = (s) => mergeGeometries([
    paint(spike(0.042, 0.08, 5), WHITE, 20, 0.04),          // big upright white ear
    paint(spike(0.026, 0.055, 5).translate(0, 0.006, 0.018), DARK, 21, 0), // dark inside
    paint(spike(0.012, 0.04, 3).rotateZ(s * 0.5).translate(-s * 0.012, 0.0, 0.022), WHITE, 22, 0), // tuft at the base
  ]).rotateZ(-s * 0.38).rotateX(-0.12).translate(s * 0.06, 0.056, -0.008);
  const ruff = (s) => paint(spike(0.028, 0.075, 4).rotateZ(s * (Math.PI / 2 + 0.55)).rotateY(-s * 0.35).translate(s * 0.07, -0.03, 0.02), WHITE, 23, 0.04);
  const octa = (rx, ry, rz) => new THREE.OctahedronGeometry(1, 0).scale(rx, ry, rz);
  rig.head.add(mesh([
    lofted(smoothRings([[-0.052, 0.04, 0.036, 0.006], [-0.02, 0.09, 0.077, 0.006], [0.035, 0.088, 0.072, 0], [0.075, 0.052, 0.045, -0.016], [0.104, 0.026, 0.022, -0.026], [0.117, 0.01, 0.008, -0.028]], 2), 12, face, 4),
    paint(at(octa(0.015, 0.011, 0.01), 0, -0.021, 0.114), '#171211', 5, 0),        // nose
    ...two((s) => paint(at(octa(0.019, 0.011, 0.006), s * 0.032, 0.03, 0.068), WHITE, 6, 0)),   // brows
    ...two((s) => paint(at(octa(0.012, 0.013, 0.008), s * 0.036, 0.009, 0.074), '#140e0c', 7, 0)), // eyes
    ...two((s) => paint(at(octa(0.004, 0.004, 0.003), s * 0.033, 0.014, 0.081), '#f6f1e6', 8, 0)), // eye glints
    ...two((s) => paint(octa(0.007, 0.03, 0.006).rotateZ(s * 0.3).translate(s * 0.042, -0.014, 0.077), DEEP, 9, 0)), // tear stripes, eye to mouth
    ...two(ruff), ...two(ear),
  ]));
  rig.head.scale.setScalar(1.2); // red pandas have big, broad heads
  // legs: four-sided prisms, dark; small folded paws
  for (const k of ['fl', 'fr', 'hl', 'hr']) {
    const L = rig.legs[k], front = k[0] === 'f';
    const up = front ? d.fUp : d.hUp, lo = front ? d.fLo : d.hLo;
    L.up.add(mesh([paint(new THREE.CylinderGeometry(front ? 0.032 : 0.042, front ? 0.026 : 0.03, up + 0.02, 8, 1, true).translate(0, -up / 2 + 0.01, 0), DARK, 11, 0.05)]));
    L.lo.add(mesh([
      paint(new THREE.CylinderGeometry(0.026, 0.022, lo, 8, 1, true).translate(0, -lo / 2, 0), DARK, 12, 0.05),
      paint(at(ell(0.028, 0.016, front ? 0.04 : 0.046, 1), 0, -lo, 0.014), DARK, 13, 0.04),
    ]));
  }
  // tail: bushy, with twelve russet and buff rings; each ring flares softly at its back edge, giving
  // the outline a gentle furry ripple. Segments start inside the one before so bends leave no gaps.
  const R = [0.042, 0.057, 0.064, 0.064, 0.058, 0.046, 0.016];
  const n = R.length - 1, Ls = d.tailSeg;
  let parent = rig.body;
  for (let i = 0; i < n; i++) {
    const seg = new THREE.Group();
    seg.position.set(...(i === 0 ? d.tailBase : [0, 0, -Ls]));
    parent.add(seg);
    const r0 = R[i], r1 = R[i + 1], rm = (r0 + r1) / 2, tip = i === n - 1;
    const rings = [[0.014, r0 * 0.88, r0 * 0.84, 0], [-Ls * 0.4, rm * 1.1, rm * 1.04, 0], [-Ls * 0.5, rm * 0.98, rm * 0.93, 0], [-Ls * 0.9, r1 * (tip ? 1 : 1.1), r1 * (tip ? 0.95 : 1.04), 0], [-Ls, r1 * 0.88, r1 * 0.84, 0]];
    const band = (z) => (tip && z < -Ls * 0.5 ? DEEP : z > -Ls * 0.49 ? RUST : BUFF);
    seg.add(mesh([paint(loft(rings, 10), (x, y, z) => band(z), 30 + i, 0.04)]));
    rig.tail.push(seg);
    parent = seg;
  }
  // a sprig of bamboo leaves held in the paw
  const sprig = [paint(at(new THREE.CylinderGeometry(0.005, 0.006, 0.16, 4), 0, 0.05, 0), '#6f8f3e', 40)];
  for (let i = 0; i < 5; i++) {
    sprig.push(paint(new THREE.ConeGeometry(0.016, 0.085, 3).translate(0, 0.04, 0).rotateZ(0.6 + (i % 2) * 0.5).rotateY(i * 1.25).translate(0, 0.08 + i * 0.012, 0), '#6aa046', 41 + i));
  }
  rig.prop.add(mesh(sprig));
  rig.prop.position.set(0, -d.fLo + 0.01, 0.02);
  rig.prop.rotation.set(0.3, 0, 0.5);
  rig.legs.fr.lo.add(rig.prop);
}

function applyPose(a) {
  const { rig } = a, P = a.P;
  rig.root.position.set(a.x, a.y, a.z);
  rig.root.rotation.set(P.rootX, a.heading, 0);
  // the somersault pivot sits at the middle of the curled-up body, not on the ground
  const pivot = a.d.ballHip || 0;
  rig.flipG.rotation.x = P.flip;
  rig.flipG.position.y = pivot + P.flipY;
  rig.body.position.y = P.hipY - pivot;
  rig.body.rotation.set(P.pitch, 0, P.roll);
  rig.chest.rotation.set(P.spineX, P.spineY, 0);
  rig.neck.rotation.set(P.neckX, P.neckY, 0);
  rig.head.rotation.set(P.headX, P.headY, P.headZ);
  for (const k of ['fl', 'fr', 'hl', 'hr']) {
    const L = rig.legs[k];
    L.up.rotation.set(P[k + 'A'], 0, P[k + 'Z'] * L.side);
    L.lo.rotation.x = P[k + 'B'];
  }
  rig.tail.forEach((seg, i) => {
    seg.rotation.x = i === 0 ? P.tailX : P.tailLift;
    seg.rotation.y = (i === 0 ? P.tailY : 0) + P.tailCurl;
  });
}

// ---------- poses (each writes the target pose a.T) ----------
function base(a) {
  const T = a.T, d = a.d;
  for (const k of KEYS) T[k] = 0;
  T.hipY = d.hipH; T.neckX = d.neckX; T.headX = d.headX;
  T.tailX = d.tailX || 0; T.tailLift = d.tailLift || 0;
  return T;
}
/** Set a leg by its angle from straight down in the world (negative = forward), whatever the body pitch. */
const leg = (T, k, world, bend = 0, splay = 0) => { T[k + 'A'] = world - T.pitch - T.rootX; T[k + 'B'] = bend; T[k + 'Z'] = splay; };

const POSE = {
  stand(a, t) {
    const T = base(a);
    T.hipY += Math.sin(t * 1.7) * 0.003;
    T.tailY = Math.sin(t * 0.8) * 0.12;
  },
  walk(a, ph) {
    const T = base(a), d = a.d;
    const s = (o) => Math.sin(TAU * (ph + o)), c = (o) => Math.cos(TAU * (ph + o));
    // lateral-sequence walk: left hind, left fore, right hind, right fore
    for (const [k, o] of [['hl', 0], ['fl', 0.25], ['hr', 0.5], ['fr', 0.75]]) {
      T[k + 'A'] = -d.amp * s(o);
      T[k + 'B'] = d.knee * Math.max(0, c(o));
    }
    T.hipY += d.bob * Math.cos(2 * TAU * ph);
    T.roll = d.roll * s(0);
    T.neckY = d.sway * s(0.25);          // the head swings with the front legs
    T.tailY = 0.18 * s(0.5);
    T.tailX += 0.12;
  },
  sit(a, t) {
    const T = base(a), d = a.d;
    T.pitch = d.sitPitch; T.hipY = d.sitHip;
    leg(T, 'hl', -1.4, 0.3, 0.32); leg(T, 'hr', -1.4, 0.3, 0.32);
    leg(T, 'fl', -0.25, 0.15, 0.06); leg(T, 'fr', -0.25, 0.15, 0.06);
    T.neckX = d.sitNeck; T.headX = d.headX;
    T.tailX = -d.sitPitch - 0.12; T.tailY = 0.7; T.tailCurl = 0.22; T.tailLift = 0;
    T.hipY += Math.sin(t * 1.5) * 0.003;
  },
  eat(a, t, reach = 0) {
    POSE.sit(a, t);
    const T = a.T, e = a.d.eat;
    // both paws up at the mouth: the right one holds the food, the left steadies it
    leg(T, 'fr', e.upper + reach * 0.5, e.lower * (1 - reach * 0.8), e.splay);
    leg(T, 'fl', e.upper + 0.1, e.lower + 0.15, e.splay);
    const chew = Math.sin(t * (a.type === 'giantPanda' ? 7 : 11));
    T.neckX = a.d.sitNeck + e.neck + chew * 0.035 - reach * 0.3;
    T.headX = e.head + chew * 0.06;
    T.headY = -0.12 + Math.sin(t * 0.9) * 0.06; T.headZ = 0.1;
  },
  lie(a, t) {
    const T = base(a), d = a.d;
    T.hipY = d.lieHip;
    leg(T, 'fl', -1.35, 0.2, 0.18); leg(T, 'fr', -1.35, 0.2, 0.18);
    leg(T, 'hl', 1.3, -0.3, 0.25); leg(T, 'hr', 1.3, -0.3, 0.25);
    T.neckX = 0.5; T.headX = 0.25; T.neckY = 0.1;
    T.tailX = -0.05; T.tailY = 0.3;
    T.hipY += Math.sin(t * 1.2) * 0.004 * d.lieHip * 10; // slow breathing
  },
  side(a, t, dir = 1) {
    POSE.lie(a, t);
    const T = a.T;
    T.hipY = a.d.sideHip; T.roll = 1.35 * dir;
    T.flA = -0.7; T.frA = -0.5; T.hlA = 0.6; T.hrA = 0.4;
    T.flB = T.frB = 0.3; T.hlB = T.hrB = -0.2;
    T.flZ = T.frZ = T.hlZ = T.hrZ = 0.1;
    T.neckX = 0.15; T.headX = 0; T.neckY = -0.25 * dir;
  },
  back(a, t) { // a giant panda flat on its back, paws in the air, rocking a little
    const T = base(a), d = a.d;
    T.hipY = d.sideHip; T.roll = Math.PI + Math.sin(t * 0.9) * 0.25;
    T.flA = -0.6; T.frA = -0.4; T.flB = T.frB = 1.0; T.hlA = -0.4; T.hrA = -0.6; T.hlB = T.hrB = -0.6;
    T.flZ = T.frZ = T.hlZ = T.hrZ = 0.35 + Math.sin(t * 1.3) * 0.15;
    T.neckX = -0.2; T.headX = -0.1; T.neckY = Math.sin(t * 0.5) * 0.3;
  },
  curl(a, t) { // a red panda curled into a ring against the cold, face resting on its tail
    POSE.lie(a, t);
    const T = a.T;
    T.roll = 0.12;
    T.spineY = 0.8;                            // the back bends round to one side...
    // legs folded flat under the body: forelegs forward then back, hind legs back then forward
    leg(T, 'fl', -1.5, 2.7, 0.05); leg(T, 'fr', -1.5, 2.7, 0.05);
    leg(T, 'hl', 1.5, -2.7, 0.08); leg(T, 'hr', 1.5, -2.7, 0.08);
    T.neckX = 0.3; T.neckY = 1.05; T.headX = 0.3; T.headY = 0.5; T.headZ = 0.3;
    T.tailX = -0.05; T.tailY = -1.25; T.tailCurl = -0.4; T.tailLift = 0.0; // ...and the tail sweeps round the same side under the chin
    T.hipY += Math.sin(t * 1.1) * 0.002;
  },
  sprawl(a, t) { // legs spread flat out to shed heat
    POSE.lie(a, t);
    const T = a.T;
    leg(T, 'fl', -1.5, 0, 0.55); leg(T, 'fr', -1.5, 0, 0.55);
    leg(T, 'hl', 1.5, 0, 0.55); leg(T, 'hr', 1.5, 0, 0.55);
    T.neckX = 0.45; T.headX = 0.1; T.neckY = 0.25;
    T.tailY = 0.15; T.tailCurl = 0.05;
  },
  branch(a, t, cold, pitch) { // resting along a branch, legs dangling either side (or curled when cold)
    if (cold) { POSE.curl(a, t); a.T.hipY = a.d.lieHip + 0.01; a.T.rootX = pitch; return; }
    const T = base(a);
    T.rootX = pitch;
    T.hipY = a.d.bodyR + 0.005;
    const sw = Math.sin(t * 0.7) * 0.05;
    leg(T, 'fl', 0.1 + sw, 0.15, 0.4); leg(T, 'fr', 0.05 - sw, 0.15, 0.4);
    leg(T, 'hl', 0.1 - sw, -0.1, 0.4); leg(T, 'hr', 0.15 + sw, -0.1, 0.4);
    T.neckX = 0.45; T.headX = 0.2; T.neckY = 0.2;
    T.tailX = -1.25 - T.rootX; T.tailY = sw; T.tailLift = -0.05;
  },
  rearUp(a, t) { // the red panda's threat display: tall on the hind legs, arms up, claws out
    const T = base(a), d = a.d;
    T.pitch = -1.38; T.hipY = d.rearHip;
    leg(T, 'hl', 0.08, 0, 0.18); leg(T, 'hr', 0.08, 0, 0.18);
    const wave = Math.sin(t * 5) * 0.12;
    leg(T, 'fl', -2.75 + wave, -0.35, 0.6); leg(T, 'fr', -2.75 - wave, -0.35, 0.6);
    T.neckX = 1.2; T.headX = 0.15; T.neckY = Math.sin(t * 1.6) * 0.25;
    T.tailX = -T.pitch - 0.35; T.tailLift = 0;
  },
  groomFace(a, t) {
    POSE.sit(a, t);
    const T = a.T, k = Math.floor(t / 2.4) % 2 ? 'fr' : 'fl', s = k === 'fl' ? 1 : -1;
    T[k + 'A'] = -2.0 + Math.sin(t * 6) * 0.15; T[k + 'B'] = -1.4; T[k + 'Z'] = -0.35;
    T.neckX = a.d.sitNeck + 0.35 + Math.sin(t * 6) * 0.08; T.headX = 0.3; T.headY = 0.3 * s; T.headZ = 0.2 * s;
  },
  groomTail(a, t) {
    POSE.sit(a, t);
    const T = a.T;
    T.tailY = 1.5; T.tailCurl = 0.25;
    T.neckX = a.d.sitNeck + 0.7; T.neckY = 0.9; T.headX = 0.4 + Math.sin(t * 7) * 0.12; T.headY = 0.3;
    T.flA += -0.6; T.flB = 0.6;
  },
  look(a, t, sitting = false) {
    sitting ? POSE.sit(a, t) : POSE.stand(a, t);
    const T = a.T;
    T.neckY = Math.sin(t * 0.55) * 0.75 + Math.sin(t * 1.7) * 0.1;
    T.neckX -= 0.15; T.headX -= 0.1; T.headZ = Math.sin(t * 0.9) * 0.12;
  },
  sniff(a, t) {
    POSE.stand(a, t);
    const T = a.T;
    T.neckX += 0.6; T.headX += 0.25;
    T.neckY = Math.sin(t * 1.2) * 0.35;
    T.headX += Math.max(0, Math.sin(t * 9)) * 0.08;
    T.flA = -0.08; T.frA = -0.08;
  },
  held(a, t) {
    const T = base(a);
    const sw = Math.sin(t * 2.2) * 0.15;
    leg(T, 'fl', sw, 0.1, 0.15); leg(T, 'fr', -sw, 0.1, 0.15);
    leg(T, 'hl', -sw * 0.8, 0, 0.15); leg(T, 'hr', sw * 0.8, 0, 0.15);
    T.neckX = 0.35; T.neckY = sw; T.tailX = -1.1;
  },
  climb(a, ph, down) {
    const T = base(a), d = a.d;
    T.rootX = down ? Math.PI / 2 : -Math.PI / 2;
    T.hipY = d.bodyR + 0.02;
    const s = (o) => Math.sin(TAU * (ph + o));
    // legs reach along the trunk and wrap around it
    for (const [k, o, front] of [['hl', 0, 0], ['fl', 0.25, 1], ['hr', 0.5, 0], ['fr', 0.75, 1]]) {
      T[k + 'A'] = (front ? -0.7 : 0.4) - 0.45 * s(o);
      T[k + 'B'] = 0.5 + 0.3 * Math.max(0, Math.cos(TAU * (ph + o)));
      T[k + 'Z'] = 0.6;
    }
    T.neckX = down ? -0.35 : -0.3; T.headX = down ? -0.25 : 0.1;
    // climbing up the tail hangs below; head first down it arcs away from the trunk and droops
    if (down) { T.tailX = 0.6; T.tailLift = 0.26; T.tailY = 0.1 * s(0); } else { T.tailX = 0.1; T.tailY = 0.1 * s(0); T.tailLift = -0.02; }
  },
  tuck(a) { // curled into a ball for a somersault
    const T = base(a), d = a.d;
    T.hipY = d.ballHip;
    T.flA = -1.3; T.frA = -1.3; T.flB = T.frB = 1.4;
    T.hlA = -1.2; T.hrA = -1.2; T.hlB = T.hrB = 0.6;
    T.neckX = 1.25; T.headX = 0.5;
  },
};

// ---------- the animals ----------
export class Animals {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'animals';
    scene.add(this.group);
    this.fur = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95, metalness: 0 });
    this.agents = new Map();
    this.obstacles = [];
    this.perches = new Map(); // maple id -> agent id
    this.env = { night: 0 };
    this.s = null;
    this.selectedId = null;
    this.onActivity = null;

    // Soft contact shadow under each animal (they move every frame, so they stay out of the shadow map).
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d'), grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(0,0,0,0.5)'); grad.addColorStop(0.6, 'rgba(0,0,0,0.25)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
    this.blobTex = new THREE.CanvasTexture(c);
    this.blobGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.7, depthWrite: false }));
    this.ring.visible = false;
    this.ring.renderOrder = 3;
    this.ring.raycast = () => {};
    scene.add(this.ring);
  }

  /** Match the animals to state: add new ones, drop removed ones, move ones that were put somewhere. */
  apply(list, s) {
    this.s = s;
    const seen = new Set();
    for (const o of list) {
      if (!DIMS[o.type]) continue;
      seen.add(o.id);
      let a = this.agents.get(o.id);
      if (!a) { a = this.spawn(o); continue; }
      if (!a.held && (o.x !== a.ox || o.z !== a.oz)) { // dropped somewhere else, or undo
        a.ox = o.x; a.oz = o.z;
        this.interrupt(a, this.landed(a, o.x, o.z));
      }
    }
    for (const [id, a] of [...this.agents]) {
      if (seen.has(id)) continue;
      a.gen?.return();
      a.rig.root.removeFromParent();
      a.blob.removeFromParent();
      a.rig.root.traverse((m) => m.geometry?.dispose());
      a.blob.material.dispose();
      this.agents.delete(id);
      if (this.selectedId === id) this.select(null);
    }
  }

  spawn(o) {
    const rig = makeRig(o.type, this.fur);
    rig.root.traverse((m) => { m.userData.animalId = o.id; });
    this.group.add(rig.root);
    const blob = new THREE.Mesh(this.blobGeo, new THREE.MeshBasicMaterial({ map: this.blobTex, transparent: true, depthWrite: false }));
    blob.renderOrder = 2;
    blob.raycast = () => {};
    this.group.add(blob);
    const [x, z] = this.s ? pushOutOfPonds(this.s.water, o.x, o.z, 0.3) : [o.x, o.z];
    const a = {
      id: o.id, type: o.type, d: DIMS[o.type], rig, blob, x, z, y: 0, heading: o.r || 0, ox: o.x, oz: o.z,
      T: {}, P: {}, rate: 5, gen: null, activity: '', held: false, clock: Math.random() * 100, lift: 0,
      probes: this.probes(rig),
    };
    base(a);
    Object.assign(a.P, a.T);
    applyPose(a);
    this.agents.set(o.id, a);
    a.gen = this.decide(a);
    return a;
  }

  /** The body's distinct vertices (faces share corners, so this is a few dozen per shape), used to keep every pose above the ground. */
  probes(rig) {
    const list = [];
    rig.root.traverse((m) => {
      if (!m.isMesh) return;
      for (let o = m; o; o = o.parent) if (o === rig.prop) return;
      const p = m.geometry.attributes.position, pts = [], seen = new Set();
      for (let i = 0; i < p.count; i++) {
        const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pts.push(p.getX(i), p.getY(i), p.getZ(i));
      }
      list.push({ m, pts: new Float32Array(pts) });
    });
    return list;
  }

  /** Lowest point of the posed body, in world space. */
  lowest(a) {
    a.rig.root.updateMatrixWorld(true);
    let min = Infinity;
    for (const { m, pts } of a.probes) {
      const e = m.matrixWorld.elements;
      for (let i = 0; i < pts.length; i += 3) {
        const y = e[1] * pts[i] + e[5] * pts[i + 1] + e[9] * pts[i + 2] + e[13];
        if (y < min) min = y;
      }
    }
    return min;
  }

  label(a, text) {
    if (a.activity === text) return;
    a.activity = text;
    this.onActivity?.(a);
  }

  /** Swap the running behaviour (the old one's `finally` blocks tidy up: prop away, perch freed). */
  interrupt(a, gen) {
    a.gen?.return();
    a.gen = gen;
    a.gen.next(0);
  }

  select(id) { this.selectedId = id; this.ring.visible = id != null && this.agents.has(id); }

  /** Raycast to an animal id (or null). */
  pick(raycaster) {
    const hit = raycaster.intersectObject(this.group, true)[0];
    return hit ? hit.object.userData.animalId ?? null : null;
  }

  // ---------- interaction ----------
  /** Tapped in View mode: a red panda rears up on its hind legs, a giant panda rolls over. */
  poke(id) {
    const a = this.agents.get(id);
    if (!a || a.held || a.busy === 'react') return;
    if (a.type === 'redPanda' && a.inTree) { a.alert = 3; return; }
    this.interrupt(a, a.type === 'redPanda' ? this.rearUp(a) : this.somersault(a, true));
  }

  hold(id) {
    const a = this.agents.get(id);
    if (!a) return;
    a.held = true;
    this.interrupt(a, this.carried(a));
  }

  moveHeld(id, x, z) {
    const a = this.agents.get(id);
    if (a) { a.x = x; a.z = z; }
  }

  /** Put down where it is; returns the spot so it can be saved. */
  release(id) {
    const a = this.agents.get(id);
    if (!a) return null;
    a.held = false;
    const [x, z] = this.settle(a.x, a.z, a.d.radius);
    a.x = x; a.z = z;
    a.ox = Math.round(x * 100) / 100; a.oz = Math.round(z * 100) / 100;
    this.interrupt(a, this.landed(a, x, z));
    return [a.ox, a.oz];
  }

  get(id) { return this.agents.get(id); }

  // ---------- per frame ----------
  update(dt, env, s) {
    this.env = env || this.env;
    this.s = s;
    this.buildObstacles(s);
    for (const a of this.agents.values()) {
      a.clock += dt;
      for (let i = 0, step = dt; i < 3; i++) {
        const r = a.gen.next(step);
        if (!r.done) break;
        a.gen = this.decide(a);
        step = 0;
      }
      if (a.alert > 0) { // startled up in a tree: head up, looking around
        a.alert -= dt;
        a.T.neckX -= 0.4; a.T.neckY = Math.sin(a.clock * 2.2) * 0.6;
      }
      const k = 1 - Math.exp(-a.rate * dt);
      for (const key of KEYS) a.P[key] += (a.T[key] - a.P[key]) * k;
      a.rig.prop.visible = !!a.prop;
      if (a.prop) a.rig.prop.scale.set(1, a.propK ?? 1, 1);
      applyPose(a);
      // Nothing goes through the ground: lift at once when a pose would dip below it, settle back gently.
      if (!a.inTree && !a.held) {
        const need = Math.max(0, -this.lowest(a));
        a.lift = need > a.lift ? need : a.lift + (need - a.lift) * Math.min(1, dt * 4);
        if (a.lift > 1e-4) a.rig.root.position.y += a.lift;
      } else a.lift = 0;
      // contact shadow: stretched along the body, fainter when up a tree
      const lying = a.P.hipY < a.d.hipH * 0.7;
      const len = (a.d.L * a.d.k + 0.5 * a.d.radius) * (lying ? 1.25 : 1.05), wid = a.d.bodyR * a.d.k * (lying ? 3.2 : 2.6);
      a.blob.position.set(a.x + Math.sin(a.heading) * a.d.L * a.d.k * 0.4, 0.012, a.z + Math.cos(a.heading) * a.d.L * a.d.k * 0.4);
      a.blob.rotation.y = a.heading;
      a.blob.scale.set(wid, 1, len);
      a.blob.material.opacity = clamp(1 - a.y / 1.4, 0.15, 1);
    }
    const sel = this.agents.get(this.selectedId);
    if (sel) {
      this.ring.visible = true;
      this.ring.position.set(sel.x, 0.03, sel.z);
      this.ring.scale.setScalar(sel.d.radius + 0.15);
    }
  }

  // ---------- the garden as the animals see it ----------
  buildObstacles(s) {
    const obs = this.obstacles;
    obs.length = 0;
    for (const o of s.objects) {
      if (o.type === 'stone') continue; // stepping stones are for walking on
      if (o.type === 'bridge') { // a row of circles along the deck
        const L = (o.len || 1.5) * (o.s || 1), n = Math.ceil(L / 0.45), c = Math.cos(o.r || 0), sn = Math.sin(o.r || 0);
        for (let i = 0; i <= n; i++) { const t = (i / n - 0.5) * L; obs.push({ id: o.id, x: o.x + c * t, z: o.z - sn * t, r: (o.w || 0.62) / 2 + 0.05 }); }
        continue;
      }
      // under a maple only the trunk is in the way; bamboo stalks fill most of the clump
      const r = o.type === 'maple' ? 0.14 * (o.s || 1) : footprint(o) * (o.type === 'bamboo' ? 0.85 : 0.9);
      obs.push({ id: o.id, x: o.x, z: o.z, r });
    }
    obs.push({ id: 'tree', x: s.tree.x, z: s.tree.z, r: 0.68 });
  }

  /** Is (x, z) free for an animal of radius R? */
  clear(x, z, R, ignore = null) {
    const lim = HALF - 0.35 - R * 0.5;
    if (Math.abs(x) > lim || Math.abs(z) > lim) return false;
    for (const p of this.s.water.ponds) {
      const dx = x - p.x, dz = z - p.z;
      if (Math.hypot(dx, dz) < pondRadiusAt(p, Math.atan2(dz, dx)) + R * 0.6) return false;
    }
    for (const o of this.obstacles) if (o.id !== ignore && Math.hypot(x - o.x, z - o.z) < o.r + R * 0.6) return false;
    return true;
  }

  /** Nearest free spot to (x, z). */
  settle(x, z, R) {
    const lim = HALF - 0.4;
    x = clamp(x, -lim, lim); z = clamp(z, -lim, lim);
    [x, z] = pushOutOfPonds(this.s.water, x, z, R * 0.6);
    if (this.clear(x, z, R)) return [x, z];
    for (let ring = 1; ring < 12; ring++) {
      for (let i = 0; i < 12; i++) {
        const ang = (i / 12) * TAU, px = x + Math.cos(ang) * ring * 0.15, pz = z + Math.sin(ang) * ring * 0.15;
        if (this.clear(px, pz, R)) return [px, pz];
      }
    }
    return [x, z];
  }

  /** A random free spot, ideally between dmin and dmax from (x, z). */
  freeSpot(type, x = 0, z = 0, dmin = 0, dmax = 99) {
    if (!this.s) return [x, z];
    this.buildObstacles(this.s);
    const R = DIMS[type].radius, lim = HALF - 0.6;
    let fallback = null;
    for (let i = 0; i < 60; i++) {
      const px = rand(-lim, lim), pz = rand(-lim, lim);
      if (!this.clear(px, pz, R + 0.1)) continue;
      const dd = Math.hypot(px - x, pz - z);
      if (dd >= dmin && dd <= dmax) return [px, pz];
      fallback = fallback || [px, pz];
    }
    return fallback || [x, z];
  }

  /** Step toward (tx, tz) for one frame, steering round obstacles, ponds, walls and other animals. */
  steer(a, tx, tz, speed, dt, ignore) {
    const d = a.d, R = d.radius;
    const dx = tx - a.x, dz = tz - a.z, dist = Math.hypot(dx, dz) || 1e-6;
    let vx = dx / dist, vz = dz / dist, ax = 0, az = 0;
    const push = (ox, oz, dd, m) => {
      if (dd >= m || dd < 1e-6) return;
      const w = (m - dd) / 0.4;
      ax += (ox / dd) * w; az += (oz / dd) * w;
      // slide round the side that leads toward the goal
      let px = -oz / dd, pz = ox / dd;
      if (px * vx + pz * vz < 0) { px = -px; pz = -pz; }
      ax += px * w * 0.9; az += pz * w * 0.9;
    };
    for (const o of this.obstacles) {
      if (o.id === ignore) continue;
      const ox = a.x - o.x, oz = a.z - o.z;
      push(ox, oz, Math.hypot(ox, oz), o.r + R * 0.6 + 0.4);
    }
    for (const p of this.s.water.ponds) {
      const ox = a.x - p.x, oz = a.z - p.z;
      push(ox, oz, Math.hypot(ox, oz), pondRadiusAt(p, Math.atan2(oz, ox)) + R * 0.6 + 0.4);
    }
    for (const b of this.agents.values()) {
      if (b === a || b.inTree) continue;
      const ox = a.x - b.x, oz = a.z - b.z;
      push(ox, oz, Math.hypot(ox, oz), R + b.d.radius + 0.1);
    }
    const near = Math.min(1, dist / 0.7);
    vx += ax * near; vz += az * near;
    const desired = Math.atan2(vx, vz);
    const diff = wrap(desired - a.heading), turn = d.turn * dt;
    a.heading = wrap(a.heading + clamp(diff, -turn, turn));
    const v = Math.min(speed, dist / Math.max(dt, 1e-3)) * Math.max(0.25, Math.cos(diff));
    a.x += Math.sin(a.heading) * v * dt;
    a.z += Math.cos(a.heading) * v * dt;
    // hard limits: stay out of ponds and solid things, inside the walls
    [a.x, a.z] = pushOutOfPonds(this.s.water, a.x, a.z, R * 0.45);
    for (const o of this.obstacles) {
      if (o.id === ignore) continue;
      const ox = a.x - o.x, oz = a.z - o.z, dd = Math.hypot(ox, oz), m = o.r * 0.85 + R * 0.35;
      if (dd < m && dd > 1e-6) { a.x = o.x + (ox / dd) * m; a.z = o.z + (oz / dd) * m; }
    }
    const lim = HALF - 0.3 - R * 0.4;
    a.x = clamp(a.x, -lim, lim); a.z = clamp(a.z, -lim, lim);
    return { dist, v };
  }

  // ---------- behaviour building blocks ----------
  *hold(a, dur, fn, ...args) {
    let t = 0;
    while (t < dur) { fn(a, t, ...args); t += yield; }
  }

  *walkTo(a, tx, tz, { speed = a.d.speed, reach = 0.08, ignore = null, maxT = 40 } = {}) {
    let t = 0, ph = a.phase || 0, last = Infinity, stuck = 0;
    a.rate = 6;
    while (t < maxT) {
      const dt = yield;
      t += dt;
      a.rate = Math.min(16, 6 + t * 20);
      const { dist, v } = this.steer(a, tx, tz, speed, dt, ignore);
      ph += (v * dt) / a.d.stride + dt * 0.15; // a little shuffle even while turning
      a.phase = ph;
      POSE.walk(a, ph);
      if (dist < reach) break;
      if (last - dist < 0.01 * dt) { stuck += dt; if (stuck > 2.5) break; } else stuck = Math.max(0, stuck - dt);
      last = dist;
    }
    a.rate = 5;
    return Math.hypot(tx - a.x, tz - a.z) < reach * 3;
  }

  *turnTo(a, heading) {
    let ph = a.phase || 0;
    a.rate = 12;
    POSE.walk(a, ph);
    for (let t = 0; t < 4;) {
      const dt = yield;
      t += dt;
      const diff = wrap(heading - a.heading);
      if (Math.abs(diff) < 0.05) break;
      a.heading = wrap(a.heading + clamp(diff, -a.d.turn * dt, a.d.turn * dt));
      ph += dt * 0.9;
      POSE.walk(a, ph);
    }
    a.phase = ph;
    a.rate = 5;
  }

  /** Smoothly move the root (position, height, heading) over `dur` seconds while posing. */
  *glide(a, dur, to, fn, ...args) {
    const from = { x: a.x, z: a.z, y: a.y, h: a.heading };
    for (let t = 0; t < dur; t += yield) {
      const k = ease(Math.min(1, t / dur));
      if (to.x != null) { a.x = from.x + (to.x - from.x) * k; a.z = from.z + (to.z - from.z) * k; }
      if (to.y != null) a.y = from.y + (to.y - from.y) * k;
      if (to.h != null) a.heading = from.h + wrap(to.h - from.h) * k;
      fn(a, t, ...args);
    }
    if (to.x != null) { a.x = to.x; a.z = to.z; }
    if (to.y != null) a.y = to.y;
    if (to.h != null) a.heading = wrap(to.h);
  }

  // ---------- time of day and weather ----------
  hour() { return this.s?.sky.hour ?? 12; }
  warmth() {
    const s = this.s, night = this.env.night || 0;
    const w = { winter: 0.1, spring: 0.5, summer: 0.9, autumn: 0.4 }[s.season] ?? 0.5;
    return w + (1 - night) * 0.1 - night * 0.25 - (s.weather === 'rain' ? 0.1 : 0) - (s.weather === 'snow' ? 0.25 : 0);
  }
  bamboos() { return this.s.objects.filter((o) => o.type === 'bamboo'); }

  // ---------- deciding what to do next ----------
  decide(a) {
    return a.type === 'redPanda' ? this.decideRed(a) : this.decideGiant(a);
  }

  decideGiant(a) {
    const h = this.hour(), night = this.env.night || 0;
    // active roughly half the day, with peaks early morning and late afternoon and a lull after midnight
    const lull = h < 4.5 || h > 23.5 ? 1 : 0;
    const act = clamp(0.55 + 0.3 * Math.max(around(h, 7, 1.6), around(h, 17, 1.6)) - 0.45 * lull - night * 0.1, 0.1, 0.9);
    const bamboo = this.pickBamboo(a);
    if (Math.random() < act) {
      const r = Math.random(), play = this.s.season === 'spring' ? 0.12 : 0.07;
      if (r < play) return Math.random() < 0.5 ? this.somersault(a) : this.rollOnBack(a);
      if (bamboo && r < 0.7) return this.eat(a, bamboo);
      if (r < 0.88) return this.wander(a);
      return this.lookAbout(a, true);
    }
    return this.rest(a);
  }

  decideRed(a) {
    if (a.afterMeal || a.woke) { a.afterMeal = a.woke = false; return this.groom(a); }
    const h = this.hour(), night = this.env.night || 0, warm = this.warmth();
    // crepuscular: busiest around dawn and dusk; warm afternoons are for lying still
    const act = clamp(0.2 + 0.7 * Math.max(around(h, 6.5, 1.4), around(h, 18.6, 1.4)) - night * 0.08 - (warm > 0.75 ? 0.1 : 0), 0.1, 0.92);
    if (Math.random() < act) {
      const bamboo = this.pickBamboo(a), r = Math.random();
      if (bamboo && r < 0.55) return this.eat(a, bamboo);
      if (r < 0.85) return this.wander(a);
      return this.lookAbout(a, Math.random() < 0.5);
    }
    const maple = this.freeMaple(a);
    if (maple && Math.random() < 0.8) return this.perch(a, maple);
    return this.rest(a);
  }

  pickBamboo(a) {
    const list = this.bamboos();
    if (!list.length) return null;
    // mostly the nearest clump, sometimes another one
    list.sort((p, q) => Math.hypot(p.x - a.x, p.z - a.z) - Math.hypot(q.x - a.x, q.z - a.z));
    return Math.random() < 0.7 || list.length === 1 ? list[0] : list[1 + Math.floor(Math.random() * (list.length - 1))];
  }

  freeMaple(a) {
    const list = this.s.objects.filter((o) => o.type === 'maple' && (!this.perches.has(o.id) || this.perches.get(o.id) === a.id));
    if (!list.length) return null;
    list.sort((p, q) => Math.hypot(p.x - a.x, p.z - a.z) - Math.hypot(q.x - a.x, q.z - a.z));
    return list[0];
  }

  /** Is a placed object still where it was when `o` (a copy) was taken? */
  stillThere(o) {
    const cur = this.s.objects.find((x) => x.id === o.id);
    return cur && cur.x === o.x && cur.z === o.z && (cur.s || 1) === (o.s || 1) && (cur.r || 0) === (o.r || 0);
  }

  // ---------- behaviours ----------
  *wander(a) {
    const legs = 1 + Math.floor(Math.random() * 2);
    for (let i = 0; i < legs; i++) {
      const far = a.type === 'giantPanda' ? [1, 3.5] : [0.8, 3];
      const [tx, tz] = this.freeSpot(a.type, a.x, a.z, far[0], far[1]);
      this.label(a, a.type === 'giantPanda' ? 'Ambling about' : 'Exploring the garden');
      const fast = a.type === 'redPanda' && Math.random() < 0.3;
      yield* this.walkTo(a, tx, tz, { speed: a.d.speed * (fast ? 1.8 : 1) });
      this.label(a, 'Sniffing around');
      yield* this.hold(a, rand(2, 5), POSE.sniff);
    }
  }

  *lookAbout(a, sitting) {
    this.label(a, sitting ? 'Sitting, looking around' : 'Looking around');
    yield* this.hold(a, rand(4, 8), POSE.look, sitting);
  }

  *eat(a, b) {
    b = { ...b };
    const R = footprint(b) * 0.85 + a.d.radius * 0.55 + 0.05;
    let spot = null;
    const a0 = Math.atan2(a.z - b.z, a.x - b.x);
    for (let i = 0; i < 12 && !spot; i++) {
      const ang = a0 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.45 + rand(-0.15, 0.15);
      const x = b.x + Math.cos(ang) * R, z = b.z + Math.sin(ang) * R;
      if (this.clear(x, z, a.d.radius * 0.8, b.id)) spot = [x, z];
    }
    if (!spot) return yield* this.wander(a);
    this.label(a, 'Heading for the bamboo');
    yield* this.walkTo(a, spot[0], spot[1], { ignore: b.id, reach: 0.1 });
    if (!this.stillThere(b) || Math.hypot(a.x - spot[0], a.z - spot[1]) > 0.4) return;
    yield* this.turnTo(a, Math.atan2(b.x - a.x, b.z - a.z));
    this.label(a, a.type === 'giantPanda' ? 'Eating bamboo, sitting up' : 'Nibbling bamboo leaves');
    a.rate = 3;
    yield* this.hold(a, 1.4, POSE.sit);
    try {
      // Giant pandas eat for 10–14 hours a day; here a bout is a minute or so of steady gnawing.
      const stalks = a.type === 'giantPanda' ? 2 + Math.floor(Math.random() * 3) : 2 + Math.floor(Math.random() * 2);
      for (let n = 0; n < stalks && this.stillThere(b); n++) {
        a.rate = 4;
        yield* this.hold(a, 0.9, POSE.eat, 1);   // reach out and pull a stalk (or a sprig of leaves)
        a.prop = true;
        a.propK = 1;
        const dur = a.type === 'giantPanda' ? rand(14, 22) : rand(8, 14);
        a.rate = 6;
        for (let t = 0; t < dur && this.stillThere(b); t += yield) {
          a.propK = 1 - 0.5 * (t / dur);
          POSE.eat(a, t);
        }
        a.prop = false;
      }
    } finally {
      a.prop = false;
      a.rate = 5;
    }
    a.afterMeal = true;
  }

  *rest(a) {
    const h = this.hour(), night = (this.env.night || 0) > 0.5, warm = this.warmth();
    const dur = rand(35, 80) * (night ? 1.6 : 1);
    a.rate = 2.5;
    if (a.type === 'giantPanda') {
      const r = Math.random();
      this.label(a, night || h < 5 ? 'Asleep' : 'Resting');
      if (r < 0.45) yield* this.hold(a, dur, POSE.lie);
      else if (r < 0.85) yield* this.hold(a, dur, POSE.side, Math.random() < 0.5 ? 1 : -1);
      else yield* this.hold(a, dur * 0.6, POSE.back);
    } else if (warm < 0.4) {
      this.label(a, 'Curled up asleep, tail over its face');
      yield* this.hold(a, dur, POSE.curl);
      a.woke = true;
    } else if (warm > 0.72) {
      this.label(a, 'Sprawled out to keep cool');
      yield* this.hold(a, dur, POSE.sprawl);
      a.woke = true;
    } else {
      this.label(a, 'Dozing');
      yield* this.hold(a, dur, POSE.lie);
      a.woke = true;
    }
    a.rate = 2;
    yield* this.hold(a, 1.5, POSE.stand);
    a.rate = 5;
  }

  *groom(a) {
    this.label(a, 'Grooming');
    a.rate = 4;
    yield* this.hold(a, 1, POSE.sit);
    a.rate = 7;
    yield* this.hold(a, rand(5, 8), POSE.groomFace);
    a.rate = 4;
    yield* this.hold(a, rand(3, 5), POSE.groomTail);
    a.rate = 5;
  }

  *rearUp(a) {
    a.busy = 'react';
    try {
      this.label(a, 'Standing tall on its hind legs (its threat display)');
      a.rate = 9;
      yield* this.hold(a, 2.6, POSE.rearUp);
      a.rate = 5;
      yield* this.hold(a, 0.8, POSE.stand);
      this.label(a, 'Keeping an eye on you');
      yield* this.hold(a, rand(2, 3), POSE.look, false);
    } finally { a.busy = null; a.rate = 5; }
  }

  *somersault(a, poked = false) {
    a.busy = poked ? 'react' : null;
    try {
      this.label(a, poked ? 'Rolling over' : 'Playing: a somersault');
      a.rate = 6;
      yield* this.hold(a, 0.7, POSE.tuck);
      // roll forward round the middle of the body, travelling about a body length, lifted at each
      // angle just enough that no part of the body goes below the ground
      const dur = 1.7, h = a.heading, x0 = a.x, z0 = a.z;
      const [tx, tz] = this.settle(x0 + Math.sin(h) * 0.9, z0 + Math.cos(h) * 0.9, a.d.radius);
      const lift = this.rollLift(a);
      a.rate = 10;
      for (let t = 0; t < dur; t += yield) {
        const k = ease(Math.min(1, t / dur));
        POSE.tuck(a);
        const f = k * (lift.length - 1), i = Math.min(lift.length - 2, Math.floor(f));
        // flip and lift are set directly: easing them would let the body lag into the ground
        a.T.flip = a.P.flip = k * TAU;
        a.T.flipY = a.P.flipY = lift[i] + (lift[i + 1] - lift[i]) * (f - i);
        a.x = x0 + (tx - x0) * k; a.z = z0 + (tz - z0) * k;
      }
      a.P.flip = 0; a.T.flip = 0; a.T.flipY = 0;
      a.rate = 4;
      yield* this.hold(a, 1.2, POSE.sit);
      this.label(a, 'Sitting up after a roll');
      yield* this.hold(a, rand(2, 4), POSE.look, true);
    } finally { a.busy = null; a.P.flip = wrap(a.P.flip); a.T.flip = 0; a.T.flipY = 0; a.rate = 5; }
  }

  /** How far to raise the curled body at each angle of a somersault (24 steps round), so it stays above the ground. */
  rollLift(a) {
    const saved = { ...a.P }, out = [], v = new THREE.Vector3();
    POSE.tuck(a);
    Object.assign(a.P, a.T);
    for (let i = 0; i <= 24; i++) {
      a.P.flip = (i / 24) * TAU; a.P.flipY = 0;
      applyPose(a);
      a.rig.root.updateMatrixWorld(true);
      let minY = Infinity;
      a.rig.root.traverse((m) => {
        if (!m.isMesh) return;
        for (let o = m; o && o !== a.rig.root; o = o.parent) if (o === a.rig.prop) return;
        const p = m.geometry.attributes.position;
        for (let j = 0; j < p.count; j++) minY = Math.min(minY, v.fromBufferAttribute(p, j).applyMatrix4(m.matrixWorld).y);
      });
      out.push(Math.max(0, a.y - minY + 0.01));
    }
    Object.assign(a.P, saved);
    applyPose(a);
    return out;
  }

  *rollOnBack(a) {
    this.label(a, 'Playing: rolling on its back');
    a.rate = 3;
    yield* this.hold(a, 1.5, POSE.side, 1);
    yield* this.hold(a, rand(6, 10), POSE.back);
    yield* this.hold(a, 1.5, POSE.side, -1);
    yield* this.hold(a, 1.2, POSE.sit);
    a.rate = 5;
  }

  *carried(a) {
    this.label(a, 'Being carried');
    a.inTree = false;
    a.rate = 8;
    const y0 = a.y;
    for (let t = 0; ; t += yield) {
      a.y = y0 + (0.22 - y0) * Math.min(1, t * 4);
      POSE.held(a, t);
    }
  }

  *landed(a, x, z) {
    a.inTree = false;
    a.T.rootX = 0;
    const [sx, sz] = this.s ? this.settle(x, z, a.d.radius) : [x, z];
    a.x = sx; a.z = sz;
    a.rate = 8;
    yield* this.glide(a, 0.35, { y: 0 }, POSE.stand);
    a.rate = 5;
    this.label(a, 'Looking around');
    yield* this.hold(a, rand(1.5, 3), POSE.look, false);
  }

  // ---------- red pandas in the maple ----------
  /** Where to climb on a placed maple: replays the maple's own random draws (see objects.js) to find its branches. */
  mapleInfo(o) {
    const rng = rngFor(o.v || 1, 'maple');
    const tilt = range(rng, -0.12, 0.12);
    let best = null;
    for (let i = 0; i < 4; i++) {
      const tiltZ = range(rng, 0.5, 1.0), yaw = i * 1.6 + rng(), h = range(rng, 0.7, 1.0);
      if (!best || tiltZ > best.a) best = { a: tiltZ, b: yaw, h };
    }
    const s = o.s || 1, c = Math.cos(o.r || 0), sn = Math.sin(o.r || 0);
    const toW = (lx, lz) => [o.x + (lx * c + lz * sn) * s, o.z + (-lx * sn + lz * c) * s];
    const dl = [-Math.sin(best.a) * Math.cos(best.b), Math.cos(best.a), Math.sin(best.a) * Math.sin(best.b)];
    const dw = [dl[0] * c + dl[2] * sn, dl[1], -dl[0] * sn + dl[2] * c];
    return {
      forkY: best.h * s,
      axis: (y) => toW(-Math.tan(tilt) * (y / s), 0),                   // trunk centre at height y
      trunkR: (y) => (0.07 - 0.03 * clamp(y / s / 1.1, 0, 1)) * s,
      yaw: Math.atan2(dw[0], dw[2]),
      elev: Math.atan2(dw[1], Math.hypot(dw[0], dw[2])),
      dir: [dw[0], dw[2]],
    };
  }

  *perch(a, o) {
    o = { ...o };
    this.perches.set(o.id, a.id);
    const m = this.mapleInfo(o);
    try {
      // 1. walk to the foot of the trunk
      const [bx, bz] = m.axis(0);
      let ux = a.x - bx, uz = a.z - bz;
      const ul = Math.hypot(ux, uz) || 1;
      ux /= ul; uz /= ul;
      this.label(a, 'Heading for the maple');
      yield* this.walkTo(a, bx + ux * 0.38, bz + uz * 0.38, { ignore: o.id, reach: 0.06 });
      if (!this.stillThere(o) || Math.hypot(a.x - bx, a.z - bz) > 0.6) return;
      const ang = Math.atan2(a.z - bz, a.x - bx);
      ux = Math.cos(ang); uz = Math.sin(ang);
      yield* this.turnTo(a, Math.atan2(-ux, -uz));
      // 2. climb: belly to the trunk, legs wrapped round it
      this.label(a, 'Climbing the maple');
      a.inTree = true;
      const onTrunk = (y) => { const [cx, cz] = m.axis(y); const off = m.trunkR(y) - 0.005; return { x: cx + ux * off, z: cz + uz * off }; };
      a.rate = 6;
      yield* this.glide(a, 0.8, { ...onTrunk(0.1), y: 0.1 }, POSE.climb, 0, false);
      const top = Math.max(0.2, m.forkY - 0.28);
      let ph = 0;
      a.rate = 14;
      while (a.y < top) {
        const dt = yield;
        if (!this.stillThere(o)) return;
        a.y = Math.min(top, a.y + 0.17 * dt);
        Object.assign(a, onTrunk(a.y));
        ph += (0.17 * dt) / 0.16;
        POSE.climb(a, ph, false);
      }
      // 3. settle into the fork along the flattest branch, slightly to one side of it
      const side = Math.random() < 0.5 ? 1 : -1;
      const [fx, fz] = m.axis(m.forkY);
      const perch = { x: fx + m.dir[0] * 0.05, z: fz + m.dir[1] * 0.05, y: m.forkY + 0.025, h: m.yaw + side * 0.32 };
      const pitch = -clamp(m.elev * 0.45, 0, 0.42);
      a.rate = 3;
      a.T.rootX = pitch;
      const cold = this.warmth() < 0.4;
      yield* this.glide(a, 1.5, perch, POSE.branch, cold, pitch);
      // 4. rest: curled up in the cold, sprawled along the branch when warm
      const night = (this.env.night || 0) > 0.5;
      this.label(a, cold ? 'Curled up in the maple, tail over its face' : this.warmth() > 0.72 ? 'Sprawled along a branch to keep cool' : 'Napping in the maple');
      const dur = rand(40, 90) * (night ? 1.6 : 1);
      for (let t = 0; t < dur; t += yield) {
        if (!this.stillThere(o)) return;
        POSE.branch(a, t, cold, pitch);
      }
      this.label(a, 'Waking up in the maple');
      a.rate = 3;
      for (let t = 0; t < 3; t += yield) { a.T.rootX = pitch; POSE.look(a, t, false); a.T.rootX = pitch; a.T.hipY = a.d.bodyR + 0.03; }
      // 5. down head first, gripping with the hind claws
      this.label(a, 'Climbing down head first');
      const hd = Math.atan2(ux, uz);
      a.rate = 4;
      yield* this.glide(a, 1.3, { ...onTrunk(m.forkY), y: m.forkY + 0.02, h: hd }, POSE.climb, 0, true);
      const bottom = a.d.reach;
      a.rate = 14;
      ph = 0;
      while (a.y > bottom) {
        const dt = yield;
        if (!this.stillThere(o)) return;
        a.y = Math.max(bottom, a.y - 0.15 * dt);
        Object.assign(a, onTrunk(a.y));
        ph += (0.15 * dt) / 0.16;
        POSE.climb(a, ph, true);
      }
      a.rate = 5;
      const [ex, ez] = this.settle(bx + ux * (0.4 + a.d.L), bz + uz * (0.4 + a.d.L), a.d.radius);
      yield* this.glide(a, 1.0, { x: ex, z: ez, y: 0 }, POSE.stand);
      a.inTree = false;
      a.woke = true;
    } finally {
      if (this.perches.get(o.id) === a.id) this.perches.delete(o.id);
      if (a.inTree && !a.held) { // the maple went away (or we were interrupted): hop down
        a.inTree = false;
        a.y = 0; a.T.rootX = 0; a.P.rootX = 0;
        [a.x, a.z] = this.settle(a.x, a.z, a.d.radius);
      }
      a.rate = 5;
    }
  }
}

export const ANIMAL_TYPES = Object.keys(DIMS);
export { SPECIES, POSE }; // POSE is exported for previews and tests
