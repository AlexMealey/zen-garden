import * as THREE from 'three';
import { mat, rockGeometry, rngFor, range, mulberry32, mergeStatic, disposeTree } from './util.js';
import { pondRadiusAt, pondOutline, streamPath, pondAt, nearestOnStream, WATER_Y } from './waterlayout.js';

const SURF_Y = WATER_Y;
const MAX_RIPPLES = 14;
const RIPPLE_LIFE = 3.2;

// Pond waves and ripples, computed per vertex on the GPU. Flat shading derives normals from
// screen-space derivatives, so displacing here keeps the faceted sparkle. The outer ring (aPin = 1)
// stays pinned to the rim.
const POND_VERT_PARS = `
  attribute float aPin;
  uniform float uWaterTime;
  uniform vec4 uRipples[${MAX_RIPPLES}];   // x, z, start time, strength (strength 0 = unused)
`;
const POND_VERT = `
  #include <begin_vertex>
  {
    vec2 pq = position.xz;
    float t = uWaterTime;
    float h = 0.0;
    if (aPin < 0.5) {
      h = 0.007 * sin(pq.x * 5.0 + t * 1.3) + 0.006 * sin(pq.y * 6.3 - t * 1.1) + 0.004 * sin((pq.x + pq.y) * 9.0 + t * 2.1);
      for (int i = 0; i < ${MAX_RIPPLES}; i++) {
        vec4 r = uRipples[i];
        float age = t - r.z;
        if (r.w <= 0.0 || age < 0.0 || age > ${RIPPLE_LIFE.toFixed(1)}) continue;
        float dd = distance(pq, r.xy) - age * 0.45;
        if (dd > -0.25 && dd < 0.06) h += 0.022 * r.w * cos(dd * 28.0) * (1.0 - age / ${RIPPLE_LIFE.toFixed(1)}) * (1.0 + dd * 3.0);
      }
    }
    transformed.y += h;
  }
`;
// Water tints, parsed once (avoids allocating colours every frame)
const C = {
  pondDay: new THREE.Color('#3c7d86'), pondNight: new THREE.Color('#183447'), pondGlow: new THREE.Color('#0b2a3a'),
  streamDay: new THREE.Color('#8fc3cf'), streamNight: new THREE.Color('#2c4c64'),
};
// The original stream's first direction: waterfall rocks are laid out relative to it.
const BASE_FALL_ANGLE = Math.atan2(-3.15 + 4.35, 3.55 - 4.45);

function flowTexture() {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = '#7fb3c0'; x.fillRect(0, 0, 64, 256);
  const r = mulberry32(4);
  for (let i = 0; i < 70; i++) {
    x.fillStyle = `rgba(255,255,255,${0.15 + r() * 0.35})`;
    const w = 1 + r() * 3, h = 10 + r() * 40;
    x.fillRect(r() * 64, r() * 256, w, h);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Everything that shapes a pond (so it is rebuilt only when one of these changes). */
const pondShapeKey = (p) => [p.x, p.z, p.r, p.shape, p.stretch, p.rot, p.seed].join();

export class Water {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.time = 0;
    this.flow = 1;
    this.data = { ponds: [], streams: [] };
    this.ponds = new Map();    // id -> { key, group, surface, uniforms, nextRipple, lilies, data }
    this.streams = new Map();  // id -> { key, group, foam, path, data }
    this.paths = [];           // stream centre lines, for the auto camera
    this.camera = null;

    this.waterTime = { value: 0 };
    this.flowTex = flowTexture();
    this.flowTex.repeat.set(1, 0.8);
    this.streamMat = new THREE.MeshPhongMaterial({ color: '#8fc3cf', map: this.flowTex, transparent: true, opacity: 0.85, shininess: 80, specular: '#666666', depthWrite: false, side: THREE.DoubleSide });
    this.fallTex = this.flowTex.clone();
    this.fallTex.repeat.set(1, 0.5);
    this.fallMat = this.streamMat.clone();
    this.fallMat.map = this.fallTex;
    this.foamMat = new THREE.MeshStandardMaterial({ color: '#f4f8f8', flatShading: true, transparent: true, opacity: 0.85 });
    this.poolMat = new THREE.MeshPhongMaterial({ color: '#3c7d86', specular: '#ffffff', shininess: 90, flatShading: true, transparent: true, opacity: 0.75, depthWrite: false });
    this.surfaceMats = [];

    // Editing overlay: outline + handles for the selected pond or stream.
    this.overlay = new THREE.Group();
    scene.add(this.overlay);
    this.handleGeo = new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2);
    this.handleMat = new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, opacity: 0.95 });
    this.handleRing = new THREE.MeshBasicMaterial({ color: '#2b2b2b', depthTest: false, transparent: true, opacity: 0.9 });
    this.srcMat = new THREE.MeshBasicMaterial({ color: '#8fd0e0', depthTest: false, transparent: true, opacity: 0.95 });
    this.lineMat = new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85, depthTest: false });
    this.selected = null;
  }

  // ---------- building ----------

  /** Sync with state.water: rebuild only the ponds/streams whose shape changed. */
  apply(w) {
    this.data = w;
    this.flow = w.flow;
    // inlet angles per pond (where streams enter, so no big rim stone blocks the mouth)
    const paths = new Map(w.streams.map((st) => [st.id, streamPath(w, st, 70)]));
    const inlets = new Map();
    for (const st of w.streams) {
      const P = paths.get(st.id);
      if (!P.target) continue;
      const end = P.pts[P.pts.length - 1];
      if (!inlets.has(P.target.id)) inlets.set(P.target.id, []);
      inlets.get(P.target.id).push(Math.atan2(end[1] - P.target.z, end[0] - P.target.x));
    }

    const seenP = new Set();
    for (const p of w.ponds) {
      seenP.add(p.id);
      const ins = (inlets.get(p.id) || []).map((a) => a.toFixed(2));
      const key = JSON.stringify([pondShapeKey(p), ins, p.lilies, p.lotus]);
      const cur = this.ponds.get(p.id);
      if (cur) cur.data = p;
      if (cur && cur.key === key) continue;
      if (cur) this.removePond(p.id);
      this.ponds.set(p.id, this.buildPond(p, inlets.get(p.id) || [], key));
    }
    for (const id of [...this.ponds.keys()]) if (!seenP.has(id)) this.removePond(id);

    const seenS = new Set();
    for (const st of w.streams) {
      seenS.add(st.id);
      const P = paths.get(st.id);
      const key = JSON.stringify([st.src, st.pts, st.w, st.meander, P.target ? pondShapeKey(P.target) : 'pool']);
      const cur = this.streams.get(st.id);
      if (cur) { cur.data = st; cur.path = P; }
      if (cur && cur.key === key) continue;
      if (cur) this.removeStream(st.id);
      this.streams.set(st.id, this.buildStream(st, P, key));
    }
    for (const id of [...this.streams.keys()]) if (!seenS.has(id)) this.removeStream(id);

    this.paths = [...this.streams.values()].map((s) => s.path);
    this.surfaceMats = [...this.ponds.values()].map((p) => p.surface.material);
    this.refreshOverlay();
  }

  removePond(id) {
    const e = this.ponds.get(id);
    if (!e) return;
    disposeTree(e.group);
    e.group.removeFromParent();
    e.surface.material.dispose();
    this.ponds.delete(id);
  }
  removeStream(id) {
    const e = this.streams.get(id);
    if (!e) return;
    disposeTree(e.group);
    e.group.removeFromParent();
    this.streams.delete(id);
  }

  buildPond(p, inlets, key) {
    const g = new THREE.Group();
    g.position.set(p.x, 0, p.z);
    this.group.add(g);
    const RA = (a) => pondRadiusAt(p, a);
    const N = 48;

    // Wall (a ribbon from the rim down to a narrower floor) and floor, following the outline.
    const wallPos = [];
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI * 2, a1 = ((i + 1) / N) * Math.PI * 2;
      const t0 = [Math.cos(a0) * RA(a0), 0, Math.sin(a0) * RA(a0)], t1 = [Math.cos(a1) * RA(a1), 0, Math.sin(a1) * RA(a1)];
      const b0 = [t0[0] * 0.82, -0.6, t0[2] * 0.82], b1 = [t1[0] * 0.82, -0.6, t1[2] * 0.82];
      wallPos.push(...t0, ...b0, ...t1, ...t1, ...b0, ...b1);
    }
    const wallGeo = new THREE.BufferGeometry();
    wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3));
    wallGeo.computeVertexNormals();
    g.add(new THREE.Mesh(wallGeo, mat('#4f6a63', { side: THREE.DoubleSide }, 0)));
    const shape = new THREE.Shape(pondOutline({ ...p, x: 0, z: 0 }, N, 0.82).map(([x, z]) => new THREE.Vector2(x, -z)));
    const bottom = new THREE.Mesh(new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2), mat('#4a5a48', {}, 0));
    bottom.position.y = -0.59;
    g.add(bottom);

    const rng = rngFor(1, p.id === 1 ? 'pond' : 'pond' + p.id);
    for (let i = 0; i < 14; i++) {
      const pe = new THREE.Mesh(rockGeometry(200 + i, 0), mat('#6b6f66', {}, 0));
      const a = rng() * Math.PI * 2, d = rng() * RA(a) * 0.7;
      pe.scale.setScalar(range(rng, 0.05, 0.12));
      pe.position.set(Math.cos(a) * d, -0.57, Math.sin(a) * d);
      g.add(pe);
    }

    // Rim stones along the outline; small ones where a stream flows in.
    let perim = 0;
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI * 2, a1 = ((i + 1) / N) * Math.PI * 2;
      perim += Math.hypot(Math.cos(a1) * RA(a1) - Math.cos(a0) * RA(a0), Math.sin(a1) * RA(a1) - Math.sin(a0) * RA(a0));
    }
    const n = Math.max(9, Math.round(perim / 0.446));
    const rimMats = [mat('#8a877f'), mat('#7b7870'), mat('#96928a')];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + range(rng, -0.06, 0.06);
      const near = inlets.some((ia) => Math.abs(Math.atan2(Math.sin(a - ia), Math.cos(a - ia))) < 0.25 * (1.35 / Math.max(0.6, RA(ia))));
      const s = near ? 0.1 : range(rng, 0.17, 0.27);
      const m = new THREE.Mesh(rockGeometry(300 + i, 0, 0.55), rimMats[i % 3]);
      m.scale.set(s * 1.3, s, s);
      m.rotation.y = -a;
      m.position.set(Math.cos(a) * (RA(a) + 0.04), 0.02, Math.sin(a) * (RA(a) + 0.04));
      m.receiveShadow = true;
      g.add(m);
    }

    // Surface: polar grid scaled to the outline, animated in the vertex shader.
    const rings = 10, segs = 44;
    const pos = [0, 0, 0], pin = [0], idx = [];
    for (let r = 1; r <= rings; r++) {
      for (let s = 0; s < segs; s++) {
        const a = (s / segs) * Math.PI * 2 + (r % 2) * (Math.PI / segs);
        const d = (r / rings) * RA(a) * 1.01;
        pos.push(Math.cos(a) * d, 0, Math.sin(a) * d);
        pin.push(r === rings ? 1 : 0);
      }
    }
    for (let s = 0; s < segs; s++) idx.push(0, 1 + ((s + 1) % segs), 1 + s);
    for (let r = 1; r < rings; r++) {
      const a0 = 1 + (r - 1) * segs, a1 = 1 + r * segs;
      for (let s = 0; s < segs; s++) {
        const s1 = (s + 1) % segs;
        if (r % 2) { idx.push(a0 + s, a1 + s, a1 + s1); idx.push(a0 + s, a1 + s1, a0 + s1); }
        else { idx.push(a0 + s, a1 + s, a0 + s1); idx.push(a0 + s1, a1 + s, a1 + s1); }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aPin', new THREE.Float32BufferAttribute(pin, 1));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const uniforms = {
      uWaterTime: this.waterTime,
      uRipples: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4(0, 0, 0, 0)) },
    };
    const surfMat = new THREE.MeshPhongMaterial({
      color: '#3c7d86', specular: '#ffffff', shininess: 90, flatShading: true, transparent: true, opacity: 0.68,
      emissive: '#000000', depthWrite: false, side: THREE.DoubleSide,
    });
    surfMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\n' + POND_VERT_PARS)
        .replace('#include <begin_vertex>', POND_VERT);
    };
    surfMat.customProgramCacheKey = () => 'pond';
    const surface = new THREE.Mesh(geo, surfMat);
    surface.position.y = SURF_Y;
    surface.renderOrder = 2;
    surface.name = 'pond';
    surface.userData.noMerge = true;
    surface.userData.pondId = p.id;
    g.add(surface);
    mergeStatic(g);

    // Lily pads and lotus
    const lilyGroup = new THREE.Group();
    lilyGroup.userData.noMerge = true;
    g.add(lilyGroup);
    const lilies = [];
    const lrng = rngFor(9, p.id === 1 ? 'lily' : 'lily' + p.id);
    const padMat = mat('#5d8c3c', { side: THREE.DoubleSide }, 1);
    for (let i = 0; i < (p.lilies || 0); i++) {
      const r = range(lrng, 0.1, 0.17);
      const pad = new THREE.Mesh(new THREE.CircleGeometry(r, 10, 0.35, Math.PI * 2 - 0.35).rotateX(-Math.PI / 2), padMat);
      const a = lrng() * Math.PI * 2, Ra = RA(a);
      const d = range(lrng, Math.min(0.45, Ra * 0.3), Math.max(Ra * 0.35, Ra - 0.25));
      pad.position.set(Math.cos(a) * d, SURF_Y + 0.012, Math.sin(a) * d);
      pad.rotation.y = lrng() * 6.3;
      pad.userData.ph = lrng() * 6;
      pad.receiveShadow = true;
      lilyGroup.add(pad);
      lilies.push(pad);
      if (p.lotus && i % 2 === 0) {
        const flower = new THREE.Group();
        const petal = mat(i % 4 ? '#f2b8c8' : '#fbf3f0');
        for (let k = 0; k < 7; k++) {
          const pm = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.08, 4), petal);
          const pa = (k / 7) * Math.PI * 2;
          pm.position.set(Math.cos(pa) * 0.025, 0.035, Math.sin(pa) * 0.025);
          pm.rotation.set(Math.sin(pa) * 0.6, 0, -Math.cos(pa) * 0.6);
          flower.add(pm);
        }
        const c = new THREE.Mesh(new THREE.IcosahedronGeometry(0.02, 0), mat('#f2cf55'));
        c.position.y = 0.035;
        flower.add(c);
        flower.position.set(r * 0.2, 0, 0);
        pad.add(flower);
      }
    }
    return { key, group: g, surface, uniforms, nextRipple: 0, lilies, data: p };
  }

  buildStream(st, P, key) {
    const g = new THREE.Group();
    this.group.add(g);
    const { pts, tan } = P;
    const N = pts.length - 1;
    const ribbon = (width, y) => {
      const pos = [], uv = [], idx = [];
      let acc = 0;
      for (let i = 0; i <= N; i++) {
        const p = pts[i], [tx, tz] = tan[i];
        const nx = -tz, nz = tx;
        const w = width * (0.85 + 0.25 * Math.sin(i * 0.45));
        if (i > 0) acc += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);
        for (let j = 0; j < 3; j++) {
          const o = (j - 1) * w * 0.5;
          pos.push(p[0] + nx * o, y - (j === 1 ? 0.004 : 0), p[1] + nz * o);
          uv.push(j / 2, acc);
        }
        if (i < N) {
          const a = i * 3;
          idx.push(a, a + 3, a + 1, a + 1, a + 3, a + 4, a + 1, a + 4, a + 2, a + 2, a + 4, a + 5);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      return geo;
    };
    const W = st.w;
    const bed = new THREE.Mesh(ribbon(W * 1.41, 0.012), mat('#5f6964', { side: THREE.DoubleSide }, 0.6));
    bed.receiveShadow = true;
    g.add(bed);
    const water = new THREE.Mesh(ribbon(W, 0.04), this.streamMat);
    water.userData.noMerge = true;
    water.renderOrder = 2;
    g.add(water);

    // Edge stones along both banks
    const rng = rngFor(2, st.id === 2 ? 'stream' : 'stream' + st.id);
    const sm = [mat('#85827a'), mat('#77746c'), mat('#908c84')];
    for (let i = 2; i < N - 1; i++) {
      if (rng() < 0.2) continue;
      const p = pts[i], [tx, tz] = tan[i];
      for (const side of [-1, 1]) {
        const off = side * range(rng, W * 0.61, W * 0.77);
        const s = range(rng, 0.06, 0.12);
        const m = new THREE.Mesh(rockGeometry(500 + i * 2 + (side > 0), 0, 0.6), sm[(i + side + 3) % 3]);
        m.scale.setScalar(s);
        m.position.set(p[0] - tz * off, 0.02, p[1] + tx * off);
        m.rotation.y = rng() * 6;
        m.receiveShadow = true;
        g.add(m);
      }
    }

    // Waterfall: a stack of rocks with a small falling sheet, turned to face down the stream.
    const src = st.src, [t0x, t0z] = tan[0];
    const turn = Math.atan2(t0z, t0x) - BASE_FALL_ANGLE, ct = Math.cos(turn), sn = Math.sin(turn);
    const big = [mat('#7c7a73'), mat('#6f6d66')];
    const stack = [[0.25, 0.25, -0.35, 0.55], [-0.35, 0.2, -0.2, 0.45], [0.05, 0.6, -0.45, 0.42], [0.45, 0.1, 0.05, 0.3], [-0.45, 0.05, 0.2, 0.28]];
    stack.forEach(([dx, dy, dz, s], i) => {
      const m = new THREE.Mesh(rockGeometry(600 + i, 1, 0.75, 0.32), big[i % 2]);
      m.scale.setScalar(s);
      m.position.set(src[0] + dx * ct - dz * sn, dy + s * 0.25, src[1] + dx * sn + dz * ct);
      m.castShadow = m.receiveShadow = true;
      g.add(m);
    });
    const fall = new THREE.Mesh(new THREE.PlaneGeometry(0.32 * (W / 0.44), 0.55), this.fallMat);
    fall.userData.noMerge = true;
    fall.position.set(src[0] - t0x * 0.02, 0.3, src[1] - t0z * 0.02);
    fall.rotation.y = Math.atan2(t0x, t0z);
    fall.rotation.x = -0.15;
    fall.renderOrder = 2;
    g.add(fall);
    const foam = [];
    const foamAt = (cx, cz, spread) => {
      for (let i = 0; i < 6; i++) {
        const f = new THREE.Mesh(new THREE.IcosahedronGeometry(0.05, 0), this.foamMat);
        f.userData.base = new THREE.Vector3(cx + range(rng, -spread, spread), 0.05, cz + range(rng, -spread, spread));
        f.userData.ph = rng() * 6;
        f.userData.noMerge = true;
        g.add(f);
        foam.push(f);
      }
    };
    foamAt(src[0] + t0x * 0.12, src[1] + t0z * 0.12, 0.1);

    // With no pond to flow into, the stream ends in a small stone-ringed pool.
    if (P.pool) {
      const end = pts[N];
      const pool = new THREE.Mesh(new THREE.CircleGeometry(0.4, 18).rotateX(-Math.PI / 2), this.poolMat);
      pool.position.set(end[0], 0.035, end[1]);
      pool.userData.noMerge = true;
      pool.renderOrder = 2;
      g.add(pool);
      const prng = rngFor(3, 'pool' + st.id);
      for (let i = 0; i < 11; i++) {
        const a = (i / 11) * Math.PI * 2 + range(prng, -0.1, 0.1);
        const s = range(prng, 0.09, 0.15);
        const m = new THREE.Mesh(rockGeometry(700 + i, 0, 0.6), sm[i % 3]);
        m.scale.set(s * 1.2, s, s);
        m.position.set(end[0] + Math.cos(a) * 0.46, 0.02, end[1] + Math.sin(a) * 0.46);
        m.rotation.y = -a;
        m.receiveShadow = true;
        g.add(m);
      }
      foamAt(end[0] - tan[N][0] * 0.25, end[1] - tan[N][1] * 0.25, 0.06);
    }
    mergeStatic(g);
    return { key, group: g, foam, path: P, data: st };
  }

  // ---------- ripples, picking ----------

  addRipple(x, z, strength = 1) {
    const p = pondAt(this.data, x, z, 0.05);
    const e = p && this.ponds.get(p.id);
    if (!e) return;
    // Ring buffer of uniform slots: the oldest ripple is replaced (they only last 3.2 s anyway).
    e.uniforms.uRipples.value[e.nextRipple].set(x - p.x, z - p.z, this.time, strength);
    e.nextRipple = (e.nextRipple + 1) % MAX_RIPPLES;
  }

  surfaceY() { return SURF_Y; }
  hit(raycaster) {
    return raycaster.intersectObjects([...this.ponds.values()].map((e) => e.surface), false)[0] || null;
  }

  /** What's under the pointer for editing: a handle of the selected item, a pond, or a stream. */
  pick(raycaster) {
    const hh = raycaster.intersectObjects(this.overlay.children.filter((c) => c.userData.handle), false)[0];
    if (hh) return { ...hh.object.userData.handle };
    const ph = this.hit(raycaster);
    if (ph) return { kind: 'pond', id: ph.object.userData.pondId };
    const g = raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.04), new THREE.Vector3());
    if (g) {
      const s = nearestOnStream(this.data, g.x, g.z);
      if (s && s.dist < s.stream.w * 0.75 + 0.08) return { kind: 'stream', id: s.stream.id };
      for (const st of this.data.streams) if (Math.hypot(g.x - st.src[0], g.z - st.src[1]) < 0.55) return { kind: 'stream', id: st.id };
    }
    return null;
  }

  // ---------- editing overlay ----------

  /** sel = { kind: 'pond' | 'stream', id } or null */
  select(sel) { this.selected = sel; this.refreshOverlay(); }

  refreshOverlay() {
    for (const c of [...this.overlay.children]) { if (c.geometry !== this.handleGeo) c.geometry.dispose(); c.removeFromParent(); }
    const sel = this.selected;
    if (!sel) return;
    const handle = (x, z, data, m = this.handleMat) => {
      const ring = new THREE.Mesh(this.handleGeo, this.handleRing);
      ring.position.set(x, 0.09, z);
      ring.renderOrder = 10;
      ring.userData.size = 1.3;
      const h = new THREE.Mesh(this.handleGeo, m);
      h.position.set(x, 0.1, z);
      h.renderOrder = 11;
      h.userData.handle = data;
      h.userData.size = 1;
      this.overlay.add(ring, h);
    };
    if (sel.kind === 'pond') {
      const p = this.data.ponds.find((q) => q.id === sel.id);
      if (!p) return;
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pondOutline(p, 64, 1.04).map(([x, z]) => new THREE.Vector3(x, 0.05, z))), this.lineMat);
      line.renderOrder = 10;
      this.overlay.add(line);
      const a = p.rot || 0, r = pondRadiusAt(p, a) + 0.12;
      handle(p.x + Math.cos(a) * r, p.z + Math.sin(a) * r, { kind: 'handle', target: 'pond', id: p.id, idx: 'edge' });
    } else if (sel.kind === 'stream') {
      const st = this.data.streams.find((q) => q.id === sel.id);
      if (!st) return;
      const P = this.streams.get(st.id)?.path || streamPath(this.data, st, 70);
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(P.pts.map(([x, z]) => new THREE.Vector3(x, 0.07, z))), this.lineMat);
      line.renderOrder = 10;
      this.overlay.add(line);
      handle(st.src[0], st.src[1], { kind: 'handle', target: 'stream', id: st.id, idx: -1 }, this.srcMat);
      st.pts.forEach((p, i) => handle(p[0], p[1], { kind: 'handle', target: 'stream', id: st.id, idx: i }));
    }
    this.scaleHandles();
  }

  /** Keep handles a constant size on screen. */
  scaleHandles() {
    if (!this.camera) return;
    for (const c of this.overlay.children) {
      if (!c.userData.size) continue;
      c.scale.setScalar(0.016 * this.camera.position.distanceTo(c.position) * c.userData.size);
      c.updateMatrixWorld(); // pickable straight away, before the next render
    }
  }

  // ---------- per frame ----------

  update(dt, env) {
    this.time += dt;
    const t = this.time;
    // Rain ripples on every pond
    if (env.rain > 0.05) {
      for (const e of this.ponds.values()) {
        if (Math.random() >= env.rain * dt * 14 * Math.min(2, e.data.r / 1.35)) continue;
        const p = e.data, a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * pondRadiusAt(p, a) * 0.92;
        this.addRipple(p.x + Math.cos(a) * d, p.z + Math.sin(a) * d, 0.5);
      }
    }
    // Waves and ripples run in the vertex shader; the CPU only hands over time and the ripple lists.
    this.waterTime.value = t;

    // Water tint follows the sky
    const night = env.night;
    for (const m of this.surfaceMats) {
      m.color.lerpColors(C.pondDay, C.pondNight, night).lerp(env.hor, 0.1);
      m.emissive.copy(C.pondGlow).multiplyScalar(night * 0.6);
      m.specular.copy(env.light).multiplyScalar(0.9);
    }
    this.poolMat.color.lerpColors(C.pondDay, C.pondNight, night);
    this.streamMat.color.lerpColors(C.streamDay, C.streamNight, night * 0.8);
    this.fallMat.color.copy(this.streamMat.color);

    const f = this.flow;
    this.flowTex.offset.y -= dt * 0.5 * f;
    this.fallTex.offset.y += dt * 1.1 * f;
    this.fallMat.opacity = 0.85 * Math.min(1, f);
    this.streamMat.opacity = 0.55 + 0.3 * Math.min(1, f);
    for (const s of this.streams.values()) {
      for (const fo of s.foam) {
        fo.visible = f > 0.05;
        const ph = fo.userData.ph + t * (2 + f * 2);
        fo.position.copy(fo.userData.base);
        fo.position.y += Math.abs(Math.sin(ph)) * 0.03;
        fo.scale.setScalar((0.7 + 0.4 * Math.sin(ph * 1.3)) * Math.min(1, f));
      }
    }
    for (const e of this.ponds.values()) {
      for (const l of e.lilies) {
        l.position.y = SURF_Y + 0.012 + Math.sin(t * 0.8 + l.userData.ph) * 0.004;
        l.rotation.y += dt * 0.02 * Math.sin(l.userData.ph);
      }
    }
    if (this.overlay.children.length) this.scaleHandles();
  }
}

export { SURF_Y };
