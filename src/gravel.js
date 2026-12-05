import * as THREE from 'three';
import { HALF, POND } from './layout.js';
import { withSnow, mulberry32 } from './util.js';

const SIZE = 1024;
const PX = SIZE / (2 * HALF);          // canvas pixels per metre
const BASE = '#808080';
const toPx = (v) => (v + HALF) * PX;

function chaikin(P, iters, closed) {
  let pts = P;
  for (let k = 0; k < iters; k++) {
    if (pts.length < 3) return pts;
    const out = closed ? [] : [pts[0]];
    const n = pts.length;
    const last = closed ? n : n - 1;
    for (let i = 0; i < last; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    if (!closed) out.push(pts[n - 1]);
    pts = out;
  }
  return pts;
}

function offset(P, o, closed) {
  const n = P.length, out = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = closed ? P[(i - 1 + n) % n] : P[Math.max(0, i - 1)];
    const b = closed ? P[(i + 1) % n] : P[Math.min(n - 1, i + 1)];
    let tx = b[0] - a[0], tz = b[1] - a[1];
    const L = Math.hypot(tx, tz) || 1;
    tx /= L; tz /= L;
    out[i] = [P[i][0] - tz * o, P[i][1] + tx * o];
  }
  return out;
}

function tracePath(ctx, P, closed) {
  ctx.beginPath();
  ctx.moveTo(P[0][0], P[0][1]);
  for (let i = 1; i < P.length; i++) ctx.lineTo(P[i][0], P[i][1]);
  if (closed) ctx.closePath();
}

/** Draw raked grooves along a pixel-space polyline. */
function drawRake(ctx, P, wpx, n, closed) {
  if (P.length < 2) return;
  P = chaikin(P, 2, closed);
  ctx.lineJoin = 'round';
  ctx.lineCap = closed ? 'butt' : 'round';
  tracePath(ctx, P, closed);
  ctx.strokeStyle = BASE; ctx.lineWidth = wpx; ctx.stroke();
  const s = wpx / n;
  for (let i = 0; i < n; i++) {
    const Q = offset(P, -wpx / 2 + s * (i + 0.5), closed);
    tracePath(ctx, Q, closed);
    ctx.strokeStyle = '#686868'; ctx.lineWidth = s * 0.72; ctx.stroke();
    ctx.strokeStyle = '#444'; ctx.lineWidth = s * 0.36; ctx.stroke();
  }
  for (let i = 0; i <= n; i++) {
    const Q = offset(P, -wpx / 2 + s * i, closed);
    tracePath(ctx, Q, closed);
    ctx.strokeStyle = i === 0 || i === n ? '#9a9a9a' : '#b4b4b4';
    ctx.lineWidth = s * (i === 0 || i === n ? 0.25 : 0.36);
    ctx.stroke();
  }
}

function drawSmooth(ctx, P, wpx) {
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.fillStyle = ctx.strokeStyle = BASE;
  if (P.length === 1) {
    ctx.beginPath(); ctx.arc(P[0][0], P[0][1], wpx / 2, 0, Math.PI * 2); ctx.fill();
    return;
  }
  P = chaikin(P, 2, false);
  ctx.globalAlpha = 0.5; tracePath(ctx, P, false); ctx.lineWidth = wpx * 1.25; ctx.stroke();
  ctx.globalAlpha = 1; ctx.lineWidth = wpx; ctx.stroke();
}

function drawDent(ctx, [x, y], rpx) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, rpx * 1.25);
  g.addColorStop(0, 'rgba(100,100,100,0.9)');
  g.addColorStop(0.7, 'rgba(112,112,112,0.8)');
  g.addColorStop(0.84, 'rgba(170,170,170,0.85)');
  g.addColorStop(1, 'rgba(128,128,128,0)');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x, y, rpx * 1.25, 0, Math.PI * 2); ctx.fill();
}

/** Render one stroke. Points may be stored centimetre ints (`p`) or live metres (`pts`). */
export function drawStroke(ctx, st) {
  let P;
  if (st.pts) P = st.pts.map(([x, z]) => [toPx(x), toPx(z)]);
  else { P = []; for (let i = 0; i < st.p.length; i += 2) P.push([toPx(st.p[i] / 100), toPx(st.p[i + 1] / 100)]); }
  const wpx = (st.w / 100) * PX;
  if (st.t === 'r') drawRake(ctx, P, wpx, st.n || 5, false);
  else if (st.t === 's') drawSmooth(ctx, P, wpx);
  else if (st.t === 'd') drawDent(ctx, P[0], wpx / 2);
  else if (st.t === 'c') {
    const r = (st.r / 100) * PX, [cx, cy] = P[0];
    const segs = Math.max(24, Math.round((2 * Math.PI * r) / 10));
    const ring = [];
    for (let i = 0; i < segs; i++) { const a = (i / segs) * Math.PI * 2; ring.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); }
    drawRake(ctx, ring, wpx, st.n || 5, true);
  }
}

export class Gravel {
  constructor(scene, renderer) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = SIZE;
    this.ctx = this.canvas.getContext('2d');
    this.committed = document.createElement('canvas');
    this.committed.width = this.committed.height = SIZE;
    this.cctx = this.committed.getContext('2d', { willReadFrequently: false });
    this.cctx.fillStyle = BASE; this.cctx.fillRect(0, 0, SIZE, SIZE);
    this.ctx.drawImage(this.committed, 0, 0);

    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.anisotropy = renderer.capabilities.getMaxAnisotropy();

    // Pebble speckle colour map
    const sp = document.createElement('canvas');
    sp.width = sp.height = 256;
    const sctx = sp.getContext('2d');
    sctx.fillStyle = '#e4ddd0'; sctx.fillRect(0, 0, 256, 256);
    const rng = mulberry32(11);
    for (let i = 0; i < 2600; i++) {
      const v = 180 + rng() * 70 | 0, w = rng() * 2.2 + 0.6;
      sctx.fillStyle = `rgb(${v},${v - 6},${v - 14})`;
      sctx.fillRect(rng() * 256, rng() * 256, w, w);
    }
    const speckle = new THREE.CanvasTexture(sp);
    speckle.colorSpace = THREE.SRGBColorSpace;
    speckle.wrapS = speckle.wrapT = THREE.RepeatWrapping;
    speckle.repeat.set(10, 10);

    // Geometry: the courtyard square with a hole for the pond
    const shape = new THREE.Shape();
    shape.moveTo(-HALF, -HALF); shape.lineTo(HALF, -HALF); shape.lineTo(HALF, HALF); shape.lineTo(-HALF, HALF); shape.closePath();
    const hole = new THREE.Path();
    hole.absarc(POND.x, -POND.z, POND.r, 0, Math.PI * 2, true);
    shape.holes.push(hole);
    const geo = new THREE.ShapeGeometry(shape, 40);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position, uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + HALF) / (2 * HALF), 1 - (pos.getZ(i) + HALF) / (2 * HALF));

    this.material = withSnow(new THREE.MeshStandardMaterial({
      color: '#ddd5c6', roughness: 1, map: speckle, bumpMap: this.tex, bumpScale: 2.2,
    }), 1, {
      key: 'gravel',
      pars: '',
      afterMap: `
        #ifdef USE_BUMPMAP
          float gh = texture2D( bumpMap, vBumpMapUv ).r;
          diffuseColor.rgb *= mix( 0.72, 1.1, smoothstep( 0.2, 0.75, gh ) );
        #endif`,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.receiveShadow = true;
    this.mesh.name = 'gravel';
    scene.add(this.mesh);

    this.drawnRef = null;
    this.drawnCount = 0;
    this.live = null;
    this.dirty = true;
  }

  /** Sync the canvas with state.strokes (incremental when strokes were only appended). */
  apply(strokes) {
    if (strokes === this.drawnRef && strokes.length >= this.drawnCount) {
      for (let i = this.drawnCount; i < strokes.length; i++) drawStroke(this.cctx, strokes[i]);
    } else {
      this.cctx.globalAlpha = 1;
      this.cctx.fillStyle = BASE; this.cctx.fillRect(0, 0, SIZE, SIZE);
      for (const st of strokes) drawStroke(this.cctx, st);
    }
    this.drawnRef = strokes;
    this.drawnCount = strokes.length;
    this.redraw();
  }

  /** Live (in-progress) stroke drawn on top of committed strokes. */
  setLive(st) { this.live = st; this.redraw(); }

  redraw() {
    this.ctx.globalAlpha = 1;
    this.ctx.drawImage(this.committed, 0, 0);
    if (this.live && this.live.pts.length) drawStroke(this.ctx, this.live);
    this.dirty = true;
  }

  update() {
    if (this.dirty) { this.tex.needsUpdate = true; this.dirty = false; }
  }
}
