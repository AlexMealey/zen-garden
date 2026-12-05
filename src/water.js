import * as THREE from 'three';
import { POND, STREAM_PTS } from './layout.js';
import { mat, rockGeometry, rngFor, range, mulberry32, mergeStatic } from './util.js';

const SURF_Y = -0.07;
const MAX_RIPPLES = 14;
const RIPPLE_LIFE = 3.2;

// Pond waves and ripples, computed per vertex on the GPU. Flat shading derives normals from
// screen-space derivatives, so displacing here keeps the faceted sparkle.
const POND_VERT_PARS = `
  uniform float uWaterTime, uEdgeR;
  uniform vec4 uRipples[${MAX_RIPPLES}];   // x, z, start time, strength (strength 0 = unused)
`;
const POND_VERT = `
  #include <begin_vertex>
  {
    vec2 pq = position.xz;
    float t = uWaterTime;
    float h = 0.0;
    if (length(pq) < uEdgeR) {            // outer ring stays pinned to the rim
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

export class Water {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.nextRipple = 0;
    this.time = 0;
    this.flow = 1;

    this.buildPond();
    this.buildStream();
    mergeStatic(this.group); // stones, basin, bed: static, so merge them (animated parts are marked noMerge)
    this.lilyGroup = new THREE.Group();
    this.group.add(this.lilyGroup);
    this.lilies = [];
  }

  buildPond() {
    const g = new THREE.Group();
    g.position.set(POND.x, 0, POND.z);
    this.group.add(g);
    this.pond = g;
    const R = POND.r;

    const wall = new THREE.Mesh(new THREE.CylinderGeometry(R, R * 0.82, 0.6, 24, 1, true), mat('#4f6a63', {}, 0));
    wall.material = wall.material.clone();
    wall.material.side = THREE.BackSide;
    wall.position.y = -0.3;
    const bottom = new THREE.Mesh(new THREE.CircleGeometry(R * 0.82, 24).rotateX(-Math.PI / 2), mat('#4a5a48', {}, 0));
    bottom.position.y = -0.59;
    g.add(wall, bottom);
    const rng = rngFor(1, 'pond');
    for (let i = 0; i < 14; i++) {
      const p = new THREE.Mesh(rockGeometry(200 + i, 0), mat('#6b6f66', {}, 0));
      const a = rng() * Math.PI * 2, d = rng() * R * 0.7;
      p.scale.setScalar(range(rng, 0.05, 0.12));
      p.position.set(Math.cos(a) * d, -0.57, Math.sin(a) * d);
      g.add(p);
    }

    // Rim stones
    const streamEnd = STREAM_PTS[STREAM_PTS.length - 1];
    const inA = Math.atan2(streamEnd[1] - POND.z, streamEnd[0] - POND.x);
    const n = 19;
    const rimMats = [mat('#8a877f'), mat('#7b7870'), mat('#96928a')];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + range(rng, -0.06, 0.06);
      const da = Math.abs(Math.atan2(Math.sin(a - inA), Math.cos(a - inA)));
      const s = da < 0.25 ? 0.1 : range(rng, 0.17, 0.27);
      const m = new THREE.Mesh(rockGeometry(300 + i, 0, 0.55), rimMats[i % 3]);
      m.scale.set(s * 1.3, s, s);
      m.rotation.y = -a;
      m.position.set(Math.cos(a) * (R + 0.04), 0.02, Math.sin(a) * (R + 0.04));
      m.receiveShadow = true;
      g.add(m);
    }

    // Surface: polar grid, animated in the vertex shader, flat shaded for a faceted sparkle
    const rings = 10, segs = 44;
    const pos = [0, 0, 0], idx = [];
    for (let r = 1; r <= rings; r++) {
      for (let s = 0; s < segs; s++) {
        const a = (s / segs) * Math.PI * 2 + (r % 2) * (Math.PI / segs);
        const d = (r / rings) * R * 1.01;
        pos.push(Math.cos(a) * d, 0, Math.sin(a) * d);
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
    geo.setIndex(idx);
    geo.computeVertexNormals();
    this.surfMat = new THREE.MeshPhongMaterial({
      color: '#3c7d86', specular: '#ffffff', shininess: 90, flatShading: true, transparent: true, opacity: 0.68,
      emissive: '#000000', depthWrite: false, side: THREE.DoubleSide,
    });
    this.pondUniforms = {
      uWaterTime: { value: 0 },
      uEdgeR: { value: ((rings - 0.5) / rings) * R * 1.01 },
      uRipples: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4(0, 0, 0, 0)) },
    };
    this.surfMat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.pondUniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\n' + POND_VERT_PARS)
        .replace('#include <begin_vertex>', POND_VERT);
    };
    this.surfMat.customProgramCacheKey = () => 'pond';
    this.surface = new THREE.Mesh(geo, this.surfMat);
    this.surface.position.y = SURF_Y;
    this.surface.renderOrder = 2;
    this.surface.name = 'pond';
    this.surface.userData.noMerge = true;
    g.add(this.surface);
  }

  buildStream() {
    const curve = new THREE.CatmullRomCurve3(STREAM_PTS.map(([x, z]) => new THREE.Vector3(x, 0, z)));
    this.curve = curve;
    const N = 70;
    const pts = curve.getSpacedPoints(N);
    const ribbon = (width, y, vScale) => {
      const pos = [], uv = [], idx = [];
      let acc = 0;
      for (let i = 0; i <= N; i++) {
        const p = pts[i];
        const tng = curve.getTangentAt(i / N);
        const nx = -tng.z, nz = tng.x;
        const w = width * (0.85 + 0.25 * Math.sin(i * 0.45));
        if (i > 0) acc += p.distanceTo(pts[i - 1]);
        for (let j = 0; j < 3; j++) {
          const o = (j - 1) * w * 0.5;
          pos.push(p.x + nx * o, y - (j === 1 ? 0.004 : 0), p.z + nz * o);
          uv.push(j / 2, acc * vScale);
        }
        if (i < N) {
          const a = i * 3;
          idx.push(a, a + 3, a + 1, a + 1, a + 3, a + 4, a + 1, a + 4, a + 2, a + 2, a + 4, a + 5);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    };
    const bed = new THREE.Mesh(ribbon(0.62, 0.012, 1), mat('#5f6964', { side: THREE.DoubleSide }, 0.6));
    bed.receiveShadow = true;
    this.group.add(bed);

    this.flowTex = flowTexture();
    this.flowTex.repeat.set(1, 0.8);
    this.streamMat = new THREE.MeshPhongMaterial({ color: '#8fc3cf', map: this.flowTex, transparent: true, opacity: 0.85, shininess: 80, specular: '#666666', depthWrite: false, side: THREE.DoubleSide });
    const stream = new THREE.Mesh(ribbon(0.44, 0.04, 1), this.streamMat);
    stream.userData.noMerge = true;
    stream.renderOrder = 2;
    this.group.add(stream);

    // Edge stones along both banks
    const rng = rngFor(2, 'stream');
    const sm = [mat('#85827a'), mat('#77746c'), mat('#908c84')];
    for (let i = 2; i < N - 1; i += 1) {
      if (rng() < 0.2) continue;
      const p = pts[i], tng = curve.getTangentAt(i / N);
      for (const side of [-1, 1]) {
        const off = side * range(rng, 0.27, 0.34);
        const s = range(rng, 0.06, 0.12);
        const m = new THREE.Mesh(rockGeometry(500 + i * 2 + (side > 0), 0, 0.6), sm[(i + side + 3) % 3]);
        m.scale.setScalar(s);
        m.position.set(p.x - tng.z * off, 0.02, p.z + tng.x * off);
        m.rotation.y = rng() * 6;
        m.receiveShadow = true;
        this.group.add(m);
      }
    }

    // Waterfall: a stack of rocks with a small falling sheet
    const src = STREAM_PTS[0];
    const big = [mat('#7c7a73'), mat('#6f6d66')];
    const stack = [[0.25, 0.25, -0.35, 0.55], [-0.35, 0.2, -0.2, 0.45], [0.05, 0.6, -0.45, 0.42], [0.45, 0.1, 0.05, 0.3], [-0.45, 0.05, 0.2, 0.28]];
    stack.forEach(([dx, dy, dz, s], i) => {
      const m = new THREE.Mesh(rockGeometry(600 + i, 1, 0.75, 0.32), big[i % 2]);
      m.scale.setScalar(s);
      m.position.set(src[0] + dx, dy + s * 0.25, src[1] + dz);
      m.castShadow = m.receiveShadow = true;
      this.group.add(m);
    });
    this.fallTex = this.flowTex.clone();
    this.fallTex.repeat.set(1, 0.5);
    this.fallMat = this.streamMat.clone();
    this.fallMat.map = this.fallTex;
    this.fallMat.side = THREE.DoubleSide;
    const tng0 = curve.getTangentAt(0);
    const fall = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.55), this.fallMat);
    fall.userData.noMerge = true;
    fall.position.set(src[0] - tng0.x * 0.02, 0.3, src[1] - tng0.z * 0.02);
    fall.rotation.y = Math.atan2(tng0.x, tng0.z);
    fall.rotation.x = -0.15;
    fall.renderOrder = 2;
    this.group.add(fall);
    this.foam = [];
    const foamMat = new THREE.MeshStandardMaterial({ color: '#f4f8f8', flatShading: true, transparent: true, opacity: 0.85 });
    for (let i = 0; i < 6; i++) {
      const f = new THREE.Mesh(new THREE.IcosahedronGeometry(0.05, 0), foamMat);
      f.userData.base = new THREE.Vector3(src[0] + tng0.x * 0.12 + range(rng, -0.1, 0.1), 0.05, src[1] + tng0.z * 0.12 + range(rng, -0.1, 0.1));
      f.userData.ph = rng() * 6;
      this.group.add(f);
      f.userData.noMerge = true;
      this.foam.push(f);
    }
  }

  /** Lily pads and lotus from the water settings. */
  apply(w) {
    this.flow = w.flow;
    this.lilyGroup.clear();
    this.lilies = [];
    const rng = rngFor(9, 'lily');
    const padMat = mat('#5d8c3c', { side: THREE.DoubleSide }, 1);
    for (let i = 0; i < w.lilies; i++) {
      const r = range(rng, 0.1, 0.17);
      const pad = new THREE.Mesh(new THREE.CircleGeometry(r, 10, 0.35, Math.PI * 2 - 0.35).rotateX(-Math.PI / 2), padMat);
      const a = rng() * Math.PI * 2, d = range(rng, 0.45, POND.r - 0.25);
      pad.position.set(POND.x + Math.cos(a) * d, SURF_Y + 0.012, POND.z + Math.sin(a) * d);
      pad.rotation.y = rng() * 6.3;
      pad.userData.ph = rng() * 6;
      pad.receiveShadow = true;
      this.lilyGroup.add(pad);
      this.lilies.push(pad);
      if (w.lotus && i % 2 === 0) {
        const flower = new THREE.Group();
        const petal = mat(i % 4 ? '#f2b8c8' : '#fbf3f0');
        for (let k = 0; k < 7; k++) {
          const p = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.08, 4), petal);
          const pa = (k / 7) * Math.PI * 2;
          p.position.set(Math.cos(pa) * 0.025, 0.035, Math.sin(pa) * 0.025);
          p.rotation.set(Math.sin(pa) * 0.6, 0, -Math.cos(pa) * 0.6);
          flower.add(p);
        }
        const c = new THREE.Mesh(new THREE.IcosahedronGeometry(0.02, 0), mat('#f2cf55'));
        c.position.y = 0.035;
        flower.add(c);
        flower.position.set(r * 0.2, 0, 0);
        pad.add(flower);
      }
    }
  }

  addRipple(x, z, strength = 1) {
    // Ring buffer of uniform slots: the oldest ripple is replaced (they only last 3.2 s anyway).
    const slot = this.pondUniforms.uRipples.value[this.nextRipple];
    slot.set(x - POND.x, z - POND.z, this.time, strength);
    this.nextRipple = (this.nextRipple + 1) % MAX_RIPPLES;
  }

  surfaceY() { return SURF_Y; }
  hit(raycaster) { return raycaster.intersectObject(this.surface, false)[0] || null; }

  update(dt, env) {
    this.time += dt;
    const t = this.time;
    // Rain ripples
    if (env.rain > 0.05 && Math.random() < env.rain * dt * 14) {
      const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * POND.r * 0.92;
      this.addRipple(POND.x + Math.cos(a) * d, POND.z + Math.sin(a) * d, 0.5);
    }
    // Waves and ripples run in the vertex shader; the CPU only hands over time and the ripple list.
    this.pondUniforms.uWaterTime.value = t;

    // Water tint follows the sky
    const night = env.night;
    this.surfMat.color.lerpColors(C.pondDay, C.pondNight, night).lerp(env.hor, 0.1);
    this.surfMat.emissive.copy(C.pondGlow).multiplyScalar(night * 0.6);
    this.surfMat.specular.copy(env.light).multiplyScalar(0.9);
    this.streamMat.color.lerpColors(C.streamDay, C.streamNight, night * 0.8);
    this.fallMat.color.copy(this.streamMat.color);

    const f = this.flow;
    this.flowTex.offset.y -= dt * 0.5 * f;
    this.fallTex.offset.y += dt * 1.1 * f;
    this.fallMat.opacity = 0.85 * Math.min(1, f);
    this.streamMat.opacity = 0.55 + 0.3 * Math.min(1, f);
    for (const fo of this.foam) {
      fo.visible = f > 0.05;
      const ph = fo.userData.ph + t * (2 + f * 2);
      fo.position.copy(fo.userData.base);
      fo.position.y += Math.abs(Math.sin(ph)) * 0.03;
      fo.scale.setScalar((0.7 + 0.4 * Math.sin(ph * 1.3)) * Math.min(1, f));
    }
    for (const l of this.lilies) {
      l.position.y = SURF_Y + 0.012 + Math.sin(t * 0.8 + l.userData.ph) * 0.004;
      l.rotation.y += dt * 0.02 * Math.sin(l.userData.ph);
    }
  }
}

export { SURF_Y };
