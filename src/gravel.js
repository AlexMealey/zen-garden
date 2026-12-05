import * as THREE from 'three';
import { HALF } from './layout.js';
import { pondOutline } from './waterlayout.js';
import { withSnow, mulberry32 } from './util.js';

const SIZE = 1024;

// The raked-height map lives on the GPU: each stroke becomes a ribbon of triangles whose fragment
// shader paints the groove profile (base, tine grooves, ridges) into a render target. Strokes are
// drawn in order in one draw call (the GPU blends primitives in submission order), the live
// stroke is drawn over a copy, and nothing is uploaded from the CPU but a few small vertex buffers.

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

const KIND = { rake: 0, smooth: 1, dent: 2, fill: 3 };

/** Collects stroke triangles: position (x, z in metres), aV (across), aB (beyond the end), aKind, aN. */
class StrokeMesh {
  constructor() { this.pos = []; this.v = []; this.b = []; this.kind = []; this.n = []; }
  vert(x, z, v, b, kind, n) { this.pos.push(x, z, 0); this.v.push(v); this.b.push(b); this.kind.push(kind); this.n.push(n); }
  quad(a, b, c, d) { for (const q of [a, b, c, a, c, d]) this.vert(...q); }

  /** A ribbon along P (metres) of total width W. Open ribbons get round caps (computed in the shader). */
  ribbon(P, W, kind, n, closed) {
    const m = P.length;
    if (m < 2) return;
    const hw = W / 2;
    const L = [], R = [];
    for (let i = 0; i < m; i++) {
      const a = closed ? P[(i - 1 + m) % m] : P[Math.max(0, i - 1)];
      const b = closed ? P[(i + 1) % m] : P[Math.min(m - 1, i + 1)];
      let tx = b[0] - a[0], tz = b[1] - a[1];
      const len = Math.hypot(tx, tz) || 1;
      tx /= len; tz /= len;
      L.push([P[i][0] + tz * hw, P[i][1] - tx * hw, tx, tz]);
      R.push([P[i][0] - tz * hw, P[i][1] + tx * hw, tx, tz]);
    }
    const segs = closed ? m : m - 1;
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % m;
      this.quad([L[i][0], L[i][1], -1, 0, kind, n], [R[i][0], R[i][1], 1, 0, kind, n], [R[j][0], R[j][1], 1, 0, kind, n], [L[j][0], L[j][1], -1, 0, kind, n]);
    }
    if (!closed) {
      for (const [i, dir] of [[0, -1], [m - 1, 1]]) { // extend half a width past each end for the round cap
        const l = L[i], r = R[i], ex = l[2] * hw * dir, ez = l[3] * hw * dir;
        this.quad([l[0], l[1], -1, 0, kind, n], [r[0], r[1], 1, 0, kind, n], [r[0] + ex, r[1] + ez, 1, 1, kind, n], [l[0] + ex, l[1] + ez, -1, 1, kind, n]);
      }
    }
  }

  /** A square of half-size r centred at (x, z); aV/aB hold the local coordinates in units of r. */
  disc(x, z, r, kind) {
    this.quad([x - r, z - r, -1, -1, kind, 0], [x + r, z - r, 1, -1, kind, 0], [x + r, z + r, 1, 1, kind, 0], [x - r, z + r, -1, 1, kind, 0]);
  }

  stroke(st) {
    const P = st.pts ? st.pts.map(([x, z]) => [x, z]) : [];
    if (!st.pts) for (let i = 0; i < st.p.length; i += 2) P.push([st.p[i] / 100, st.p[i + 1] / 100]);
    const w = st.w / 100;
    if (st.t === 'r') { if (P.length >= 2) this.ribbon(chaikin(P, 2, false), w, KIND.rake, st.n || 5, false); }
    else if (st.t === 's') {
      if (P.length === 1) this.disc(P[0][0], P[0][1], w / 2 * 1.25, KIND.smooth);
      else this.ribbon(chaikin(P, 2, false), w * 1.25, KIND.smooth, 0, false);
    } else if (st.t === 'd') this.disc(P[0][0], P[0][1], (w / 2) * 1.25, KIND.dent);
    else if (st.t === 'c') {
      const r = st.r / 100, [cx, cz] = P[0];
      const segs = Math.max(24, Math.round((2 * Math.PI * r * (SIZE / (2 * HALF))) / 10));
      const ring = [];
      for (let i = 0; i < segs; i++) { const a = (i / segs) * Math.PI * 2; ring.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]); }
      this.ribbon(chaikin(ring, 2, true), w, KIND.rake, st.n || 5, true);
    }
  }

  fill() { this.quad([-HALF, -HALF, 0, 0, KIND.fill, 0], [HALF, -HALF, 0, 0, KIND.fill, 0], [HALF, HALF, 0, 0, KIND.fill, 0], [-HALF, HALF, 0, 0, KIND.fill, 0]); }

  /** Write into (or replace the contents of) a BufferGeometry. */
  into(geo) {
    const set = (name, arr, size) => geo.setAttribute(name, new THREE.Float32BufferAttribute(arr, size));
    set('position', this.pos, 3); set('aV', this.v, 1); set('aB', this.b, 1); set('aKind', this.kind, 1); set('aN', this.n, 1);
    return this.pos.length / 3;
  }
}

// Heights, as grey levels (0.5 = undisturbed gravel), matching the old canvas look.
const STROKE_VERT = `
  attribute float aV, aB, aKind, aN;
  varying float vV, vB, vKind, vN;
  void main() {
    vV = aV; vB = aB; vKind = aKind; vN = aN;
    gl_Position = vec4(position.x / ${HALF.toFixed(1)}, -position.y / ${HALF.toFixed(1)}, 0.0, 1.0);
  }`;
const STROKE_FRAG = `
  varying float vV, vB, vKind, vN;
  float cover(float d, float r, float aa) { return 1.0 - smoothstep(r - aa, r + aa, d); }
  void main() {
    float k = floor(vKind + 0.5);
    float h = 0.5, a = 1.0;
    if (k > 2.5) { h = 0.5; }                                   // fill
    else if (k > 1.5) {                                          // dent: radial profile
      float r = length(vec2(vV, vB)) * 1.0;                      // 0..1 over 1.25 x radius
      float x = r;                                               // gradient stops at 0, .7, .84, 1
      if (x < 0.7) { h = mix(100.0, 112.0, x / 0.7) / 255.0; a = mix(0.9, 0.8, x / 0.7); }
      else if (x < 0.84) { float u = (x - 0.7) / 0.14; h = mix(112.0, 170.0, u) / 255.0; a = mix(0.8, 0.85, u); }
      else if (x < 1.0) { float u = (x - 0.84) / 0.16; h = mix(170.0, 128.0, u) / 255.0; a = mix(0.85, 0.0, u); }
      else discard;
      gl_FragColor = vec4(h, h, h, a);
      return;
    } else if (k > 0.5) {                                        // smooth: soft 25% halo around a solid core
      float d = length(vec2(vV, vB));
      float aa = fwidth(d) + 1e-4;
      a = max(cover(d, 1.0, aa) * 0.5, cover(d, 0.8, aa));
    } else {                                                     // rake: n tine grooves with ridges between
      float n = vN;
      float u = (vV + 1.0) * 0.5 * n;                            // 0..n across
      float b = vB * n * 0.5;                                    // distance past the end, in tine widths
      float aa = fwidth(u) + 1e-4;
      a = cover(length(vec2(abs(u - n * 0.5) / (n * 0.5), vB)), 1.0, aa / (n * 0.5));
      float f = fract(u);
      float dc = length(vec2(abs(f - 0.5), b));
      float db = length(vec2(min(f, 1.0 - f), b));
      float de = length(vec2(min(u, n - u), b));                 // distance to the outer edges
      h = mix(h, 104.0 / 255.0, cover(dc, 0.36, aa));
      h = mix(h, 68.0 / 255.0, cover(dc, 0.18, aa));
      float edge = step(de, 0.5);
      h = mix(h, mix(180.0, 154.0, edge) / 255.0, cover(db, mix(0.18, 0.125, edge), aa));
    }
    if (a < 0.004) discard;
    gl_FragColor = vec4(h, h, h, a);
  }`;
const COPY_FRAG = `uniform sampler2D uSrc; varying vec2 vUv; void main() { gl_FragColor = texture2D(uSrc, vUv); }`;
const COPY_VERT = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export class Gravel {
  /** The courtyard square with a hole for each pond. */
  static surface(ponds) {
    const shape = new THREE.Shape();
    shape.moveTo(-HALF, -HALF); shape.lineTo(HALF, -HALF); shape.lineTo(HALF, HALF); shape.lineTo(-HALF, HALF); shape.closePath();
    for (const p of ponds) shape.holes.push(new THREE.Path(pondOutline(p, 64).map(([x, z]) => new THREE.Vector2(x, -z))));
    const geo = new THREE.ShapeGeometry(shape, 40);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position, uv = geo.attributes.uv;
    // v = 1 at z = -HALF, matching the render target, where the vertex shader maps z = -HALF to the top
    for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + HALF) / (2 * HALF), 1 - (pos.getZ(i) + HALF) / (2 * HALF));
    return geo;
  }

  /** Re-cut the pond holes (raking is left untouched). */
  setPonds(ponds) {
    const key = JSON.stringify(ponds.map((p) => [p.x, p.z, p.r, p.shape, p.stretch, p.rot, p.seed]));
    if (key === this.pondKey) return;
    this.pondKey = key;
    this.mesh.geometry.dispose();
    this.mesh.geometry = Gravel.surface(ponds);
  }

  constructor(scene, renderer) {
    this.renderer = renderer;
    const target = () => {
      const rt = new THREE.WebGLRenderTarget(SIZE, SIZE, {
        depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      });
      rt.texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
      return rt;
    };
    this.committed = target();   // all saved strokes
    this.display = target();     // committed + the stroke being raked right now
    this.rtCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.strokeMat = new THREE.ShaderMaterial({
      vertexShader: STROKE_VERT, fragmentShader: STROKE_FRAG, transparent: true, depthTest: false, depthWrite: false,
    });
    this.batch = new THREE.Mesh(new THREE.BufferGeometry(), this.strokeMat);
    this.batch.frustumCulled = false;
    this.batchScene = new THREE.Scene().add(this.batch);
    this.copyMat = new THREE.ShaderMaterial({ vertexShader: COPY_VERT, fragmentShader: COPY_FRAG, uniforms: { uSrc: { value: this.committed.texture } }, depthTest: false, depthWrite: false });
    const copy = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.copyMat);
    copy.frustumCulled = false;
    this.copyScene = new THREE.Scene().add(copy);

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

    const geo = Gravel.surface([]);

    this.material = withSnow(new THREE.MeshStandardMaterial({
      color: '#ddd5c6', roughness: 1, map: speckle, bumpMap: this.committed.texture, bumpScale: 2.2,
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
    this.mesh.matrixAutoUpdate = false;
    scene.add(this.mesh);

    this.drawnRef = null;
    this.drawnCount = 0;
    this.live = null;
    this.pending = null;   // StrokeMesh waiting to be drawn into `committed`
    this.clearFirst = true;
    this.liveDirty = false;
  }

  /** Sync the height map with state.strokes (incremental when strokes were only appended). */
  apply(strokes) {
    const append = strokes === this.drawnRef && strokes.length >= this.drawnCount && !this.clearFirst;
    const sm = append && this.pending ? this.pending : new StrokeMesh();
    if (!append) { this.clearFirst = true; sm.fill(); }
    for (let i = append ? this.drawnCount : 0; i < strokes.length; i++) sm.stroke(strokes[i]);
    this.pending = sm;
    this.drawnRef = strokes;
    this.drawnCount = strokes.length;
    this.liveDirty = true;
  }

  /** Live (in-progress) stroke drawn on top of committed strokes. */
  setLive(st) { this.live = st && st.pts.length ? st : null; this.liveDirty = true; }

  draw(sm, target) {
    const r = this.renderer;
    const n = sm.into(this.batch.geometry);
    if (!n) return;
    r.setRenderTarget(target);
    r.render(this.batchScene, this.rtCam);
  }

  /** Called once per frame: does any pending GPU drawing. */
  update() {
    if (!this.pending && !this.liveDirty) return;
    const r = this.renderer;
    const prevTarget = r.getRenderTarget(), prevAuto = r.autoClear, prevShadow = r.shadowMap.autoUpdate;
    r.autoClear = false;
    if (this.pending) { this.draw(this.pending, this.committed); this.pending = null; this.clearFirst = false; }
    if (this.live) {
      r.setRenderTarget(this.display);
      r.render(this.copyScene, this.rtCam);
      const sm = new StrokeMesh();
      sm.stroke(this.live);
      this.draw(sm, this.display);
      this.material.bumpMap = this.display.texture;
    } else this.material.bumpMap = this.committed.texture;
    this.liveDirty = false;
    r.setRenderTarget(prevTarget);
    r.autoClear = prevAuto;
    r.shadowMap.autoUpdate = prevShadow;
  }
}
