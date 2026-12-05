import * as THREE from 'three';
import { CATALOG, footprint } from './layout.js';
import { mat, rockGeometry, rngFor, range, withSnow, faceShade, disposeTree, mergeStatic, globalUniforms } from './util.js';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';

const SEASONAL = {
  maple:  { spring: '#9acb5c', summer: '#5c9a3e', autumn: '#d0402c', winter: null },
  shrub:  { spring: '#5f8e45', summer: '#4d7f3a', autumn: '#7d7a3a', winter: '#4e6a40' },
  flower: { spring: '#e46a9a', summer: '#f0a0bf', autumn: null, winter: null },
  moss:   { spring: '#6f9a44', summer: '#5a8a3a', autumn: '#7f8a40', winter: '#5d6e45' },
  bamboo: { spring: '#7fa84f', summer: '#6a9a45', autumn: '#94a050', winter: '#7a8a50' },
};

function seasonalMat(kind) {
  return withSnow(new THREE.MeshStandardMaterial({ color: SEASONAL[kind].spring, flatShading: true, roughness: 0.9, vertexColors: kind !== 'flower' }), 1);
}

// Bamboo sway runs in the vertex shader: each stalk's vertices carry a phase (aSway), and the
// stalk leans by its height times a small angle. Flat shading takes normals from derivatives,
// so the lean needs no normal update. (The shadow keeps the resting pose; sway is too small to see there.)
const wind = { value: 1 };
function swayMat(base) {
  const m = base.clone();
  m.userData.sway = true;
  m.onBeforeCompile = (sh, r) => {
    base.onBeforeCompile(sh, r);
    sh.uniforms.uTime = globalUniforms.uTime;
    sh.uniforms.uWind = wind;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aSway;\nuniform float uTime, uWind;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed.xz += vec2(cos(aSway * 3.1), sin(aSway * 3.1)) * position.y * sin(uTime * 0.9 + aSway) * 0.025 * uWind;`);
  };
  m.customProgramCacheKey = () => 'snow-sway';
  return m;
}

export class Objects {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'objects';
    scene.add(this.group);
    this.byId = new Map();
    this.lanterns = [];
    this.selectedId = null;
    this.seasonMats = {};
    for (const k of Object.keys(SEASONAL)) this.seasonMats[k] = seasonalMat(k);
    this.swayMats = { bamboo: swayMat(this.seasonMats.bamboo), shrub: swayMat(this.seasonMats.shrub) };
    this.lanternGlow = new THREE.MeshStandardMaterial({ color: '#fff4dc', emissive: '#ffb055', emissiveIntensity: 0, flatShading: true });
    this.lights = [];
    for (let i = 0; i < 4; i++) {
      const l = new THREE.PointLight('#ffb35c', 0, 4.5, 1.6);
      scene.add(l);
      this.lights.push(l);
    }
    // Cheap fake light: a soft additive pool of light on the gravel under each lantern.
    const gc = document.createElement('canvas');
    gc.width = gc.height = 128;
    const gx = gc.getContext('2d');
    const grad = gx.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,190,110,1)');
    grad.addColorStop(0.35, 'rgba(255,170,90,0.45)');
    grad.addColorStop(1, 'rgba(255,160,80,0)');
    gx.fillStyle = grad;
    gx.fillRect(0, 0, 128, 128);
    const glowTex = new THREE.CanvasTexture(gc);
    glowTex.colorSpace = THREE.SRGBColorSpace;
    this.poolMat = new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    this.poolGeo = new THREE.PlaneGeometry(2.6, 2.6).rotateX(-Math.PI / 2);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.7, depthWrite: false }));
    this.ring.visible = false;
    this.ring.renderOrder = 3;
    scene.add(this.ring);
    this.season = 'spring';
  }

  /** Rebuild objects to match state (reuses meshes whose definition is unchanged). */
  apply(list) {
    const seen = new Set();
    for (const o of list) {
      seen.add(o.id);
      let e = this.byId.get(o.id);
      const key = o.type + ':' + o.v + (o.type === 'bridge' ? `:${o.len || 1.5}:${o.w || 0.62}` : '');
      if (e && e.key !== key) { this.remove(o.id); e = null; }
      if (!e) {
        const mesh = this.build(o);
        mesh.userData.objId = o.id;
        this.group.add(mesh);
        e = { mesh, key };
        this.byId.set(o.id, e);
      }
      e.mesh.position.set(o.x, 0, o.z);
      e.mesh.rotation.y = o.r || 0;
      e.mesh.scale.set(...scaleFor(o));
      e.data = o;
    }
    for (const id of [...this.byId.keys()]) if (!seen.has(id)) this.remove(id);
    this.lanterns = [...this.byId.values()].filter((e) => e.data.type === 'lantern');
    this.updateRing();
  }

  remove(id) {
    const e = this.byId.get(id);
    if (!e) return;
    this.group.remove(e.mesh);
    disposeTree(e.mesh);
    this.byId.delete(id);
  }

  select(id) { this.selectedId = id; this.updateRing(); }

  updateRing() {
    const e = this.selectedId != null ? this.byId.get(this.selectedId) : null;
    this.ring.visible = !!e;
    if (e) {
      const r = footprint(e.data) + 0.12;
      this.ring.scale.setScalar(r);
      this.ring.position.set(e.data.x, 0.03, e.data.z);
    }
  }

  /** Raycast to an object id (or null). */
  pick(raycaster) {
    const hit = raycaster.intersectObject(this.group, true).find((h) => !h.object.userData.seeThrough);
    if (!hit) return null;
    let o = hit.object;
    while (o && o.userData.objId == null) o = o.parent;
    return o ? o.userData.objId : null;
  }

  setSeason(season) {
    this.season = season;
    for (const [k, m] of Object.entries(this.seasonMats)) {
      const c = SEASONAL[k][season];
      if (c) m.color.set(c);
    }
    for (const [k, m] of Object.entries(this.swayMats)) m.color.copy(this.seasonMats[k].color);
    for (const e of this.byId.values()) {
      e.mesh.traverse((o) => {
        if (o.userData.kind === 'maple') o.visible = !!SEASONAL.maple[season];
        if (o.userData.kind === 'flower') o.visible = !!SEASONAL.flower[season];
      });
    }
  }

  /** Number of real point lights for lanterns. Fixed per setting so night falling never recompiles shaders. */
  setLightCount(n) {
    this.lights.forEach((l, i) => { l.visible = i < n; });
  }

  update(dt, t, env, maxLights) {
    const night = env.night;
    // stronger fake pool when there are no real lights to do the job
    this.poolMat.opacity = night * (maxLights > 0 ? 0.35 : 0.6);
    this.lanternGlow.emissiveIntensity = night * 2.2;
    this.lanternGlow.color.set(night > 0.2 ? '#fff0d0' : '#e9e2d0');
    this.lights.forEach((l, i) => {
      const e = this.lanterns[i];
      if (e && i < maxLights) {
        l.intensity = night * 2.6 * (e.data.s || 1) * (0.94 + 0.06 * Math.sin(t * 7 + i * 3) * Math.sin(t * 3.1 + i));
        l.position.set(e.data.x, 0.75 * (e.data.s || 1), e.data.z);
      } else l.intensity = 0;
    });
    wind.value = 1 + env.rain; // bamboo sways in its vertex shader
  }

  // ---------- builders ----------
  build(o) {
    const g = new THREE.Group();
    const rng = rngFor(o.v || 1, o.type);
    const add = (mesh, shadow = true) => { mesh.castShadow = shadow; mesh.receiveShadow = true; g.add(mesh); return mesh; };
    const stone = mat('#8d8a83');
    const stoneDark = mat('#7a776f');
    switch (o.type) {
      case 'rock': {
        const m = add(new THREE.Mesh(rockGeometry(o.v * 13 + 1, 1, 0.62, 0.32), rng() < 0.5 ? stone : stoneDark));
        m.scale.set(0.5, 0.5, 0.42); m.position.y = 0.12;
        break;
      }
      case 'boulder': {
        const m = add(new THREE.Mesh(rockGeometry(o.v * 17 + 3, 1, 1.0, 0.3), mat('#7f7c75')));
        m.scale.set(0.36, 0.75, 0.32); m.position.y = 0.45; m.rotation.z = range(rng, -0.15, 0.15);
        break;
      }
      case 'slab': {
        const m = add(new THREE.Mesh(rockGeometry(o.v * 19 + 5, 1, 0.3, 0.25), mat('#94918a')));
        m.scale.set(0.6, 0.6, 0.42); m.position.y = 0.05;
        break;
      }
      case 'stone': {
        const geo = new THREE.CylinderGeometry(0.27, 0.29, 0.07, 7);
        const p = geo.attributes.position;
        for (let i = 0; i < p.count; i++) {
          const r = rngFor(o.v, `${p.getX(i).toFixed(2)},${p.getZ(i).toFixed(2)}`)();
          p.setX(i, p.getX(i) * (0.85 + r * 0.3)); p.setZ(i, p.getZ(i) * (0.8 + r * 0.25));
        }
        geo.computeVertexNormals();
        const m = add(new THREE.Mesh(geo, mat('#9c978d')));
        m.position.y = 0.02;
        break;
      }
      case 'moss': {
        const m = add(new THREE.Mesh(faceShade(rockGeometry(o.v * 23 + 7, 1, 0.4, 0.2), rng, [1, 1, 1], 0.25), this.seasonMats.moss));
        m.scale.set(0.6, 0.45, 0.5); m.position.y = 0.02;
        break;
      }
      case 'lantern': {
        const parts = [
          [new THREE.CylinderGeometry(0.2, 0.24, 0.1, 6), 0.05],
          [new THREE.CylinderGeometry(0.07, 0.09, 0.4, 6), 0.3],
          [new THREE.CylinderGeometry(0.2, 0.16, 0.08, 6), 0.54],
        ];
        for (const [geo, y] of parts) { const m = add(new THREE.Mesh(geo, stone)); m.position.y = y; }
        const box = add(new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.2, 6), this.lanternGlow), false);
        box.position.y = 0.68;
        for (let i = 0; i < 6; i++) {
          const post = add(new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.2, 0.04), stone));
          const a = (i / 6) * Math.PI * 2;
          post.position.set(Math.cos(a) * 0.14, 0.68, Math.sin(a) * 0.14);
        }
        const roof = add(new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.2, 6), stoneDark));
        roof.position.y = 0.88;
        const knob = add(new THREE.Mesh(new THREE.IcosahedronGeometry(0.05, 0), stoneDark));
        knob.position.y = 1.0;
        break;
      }
      case 'shrub': {
        const parts = [];
        const n = 4 + Math.floor(rng() * 3);
        for (let i = 0; i < n; i++) {
          const b = new THREE.IcosahedronGeometry(range(rng, 0.2, 0.32), 1);
          b.scale(1, 0.7, 1);
          b.translate(range(rng, -0.22, 0.22), range(rng, 0.18, 0.32), range(rng, -0.22, 0.22));
          parts.push(faceShade(b, rng, [1, 1, 1], 0.2));
        }
        const geo = mergeGeometries(parts);
        add(new THREE.Mesh(geo, this.seasonMats.shrub));
        // flowers
        const fl = [];
        for (let i = 0; i < 26; i++) {
          const f = new THREE.IcosahedronGeometry(0.035, 0);
          const a = rng() * Math.PI * 2, h = range(rng, 0.2, 0.55);
          f.translate(Math.cos(a) * range(rng, 0.25, 0.42), h, Math.sin(a) * range(rng, 0.25, 0.42));
          fl.push(f);
        }
        const fm = new THREE.Mesh(mergeGeometries(fl), this.seasonMats.flower);
        fm.userData.kind = 'flower';
        fm.visible = !!SEASONAL.flower[this.season];
        add(fm, false);
        break;
      }
      case 'bamboo': {
        const n = 5 + Math.floor(rng() * 4);
        for (let i = 0; i < n; i++) {
          const stalk = new THREE.Group();
          const h = range(rng, 1.6, 2.6);
          const segs = Math.round(h / 0.35);
          const geos = [];
          for (let s = 0; s < segs; s++) {
            const c = new THREE.CylinderGeometry(0.03, 0.033, 0.34, 6).toNonIndexed();
            c.translate(0, s * 0.35 + 0.17, 0);
            geos.push(c);
            const node = new THREE.CylinderGeometry(0.038, 0.038, 0.02, 6).toNonIndexed();
            node.translate(0, s * 0.35 + 0.34, 0);
            geos.push(node);
          }
          const sm = new THREE.Mesh(faceShade(mergeGeometries(geos), rng, [1, 1, 1], 0.12), this.swayMats.bamboo);
          sm.castShadow = true;
          stalk.add(sm);
          const lv = [];
          for (let k = 0; k < 10; k++) {
            const leaf = new THREE.ConeGeometry(0.035, 0.28, 3).toNonIndexed();
            leaf.rotateZ(range(rng, 1.0, 2.0)).rotateY(rng() * 6.3);
            leaf.translate(range(rng, -0.12, 0.12), h - range(rng, 0, 0.6), range(rng, -0.12, 0.12));
            lv.push(faceShade(leaf, rng, [1, 1, 1], 0.3));
          }
          const lm = new THREE.Mesh(mergeGeometries(lv), this.swayMats.shrub);
          lm.userData.seeThrough = true;
          lm.castShadow = true;
          stalk.add(lm);
          const a = rng() * Math.PI * 2, d = rng() * 0.32;
          stalk.position.set(Math.cos(a) * d, 0, Math.sin(a) * d);
          stalk.rotation.set(range(rng, -0.06, 0.06), rng() * 6, 0);
          const ph = rng() * 6; // same draw order as before, so existing bamboo keeps its layout
          for (const m of [sm, lm]) m.geometry.setAttribute('aSway', new THREE.BufferAttribute(new Float32Array(m.geometry.attributes.position.count).fill(ph), 1));
          g.add(stalk);
        }
        break;
      }
      case 'maple': {
        const trunk = add(new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.07, 1.1, 6).translate(0, 0.55, 0), mat('#5d4434')));
        trunk.rotation.z = range(rng, -0.12, 0.12);
        const br = [];
        for (let i = 0; i < 4; i++) {
          const b = new THREE.CylinderGeometry(0.015, 0.03, 0.5, 5).translate(0, 0.25, 0).toNonIndexed();
          b.rotateZ(range(rng, 0.5, 1.0)).rotateY(i * 1.6 + rng());
          b.translate(0, range(rng, 0.7, 1.0), 0);
          br.push(b);
        }
        add(new THREE.Mesh(mergeGeometries(br), mat('#5d4434'))).userData.seeThrough = true;
        const parts = [];
        for (let i = 0; i < 7; i++) {
          const b = new THREE.IcosahedronGeometry(range(rng, 0.22, 0.34), 0);
          b.scale(1, 0.6, 1);
          b.translate(range(rng, -0.4, 0.4), range(rng, 1.05, 1.45), range(rng, -0.4, 0.4));
          parts.push(faceShade(b, rng, [1, 1, 1], 0.3));
        }
        const crown = add(new THREE.Mesh(mergeGeometries(parts), this.seasonMats.maple));
        crown.userData.kind = 'maple';
        crown.userData.seeThrough = true;
        crown.visible = !!SEASONAL.maple[this.season];
        break;
      }
      case 'bridge': {
        const wood = mat('#8a3b2c', { roughness: 0.8 });
        const plank = mat('#9a7a58');
        // Length and width are adjustable: planks follow the length, the arch rises gently with it.
        const L = o.len || 1.5, W = o.w || 0.62;
        const N = Math.max(5, Math.round(L / 0.1875) + 1), rise = 0.22 * Math.sqrt(L / 1.5);
        const pw = Math.min(0.2, (L / (N - 1)) * 0.95);
        for (let i = 0; i < N; i++) {
          const t = i / (N - 1) - 0.5;
          const m = add(new THREE.Mesh(new THREE.BoxGeometry(pw, 0.05, W), plank));
          m.position.set(t * L, 0.08 + rise * (1 - 4 * t * t), 0);
          m.rotation.z = -8 * rise * t / L * 1.2;
        }
        const posts = Math.max(3, Math.round(L / 0.375) + 1), side0 = W / 2 - 0.01;
        for (const side of [-1, 1]) {
          for (let i = 0; i < posts; i++) {
            const t = i / (posts - 1) - 0.5;
            const post = add(new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.32, 0.05), wood));
            post.position.set(t * L, 0.24 + rise * (1 - 4 * t * t), side * side0);
          }
          const pts = [];
          for (let i = 0; i <= 12; i++) { const t = i / 12 - 0.5; pts.push(new THREE.Vector3(t * L, 0.4 + rise * (1 - 4 * t * t), side * side0)); }
          const rail = add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 12, 0.025, 4), wood));
          rail.castShadow = true;
        }
        break;
      }
      case 'basin': {
        const m = add(new THREE.Mesh(rockGeometry(o.v * 29 + 11, 1, 0.75, 0.2), stone));
        m.scale.set(0.3, 0.3, 0.3); m.position.y = 0.15;
        const water = add(new THREE.Mesh(new THREE.CircleGeometry(0.15, 10).rotateX(-Math.PI / 2),
          new THREE.MeshPhongMaterial({ color: '#4d8a92', shininess: 100, flatShading: true })), false);
        water.position.y = 0.3;
        const spout = add(new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.4, 6), mat('#7fa84f')));
        spout.rotation.z = Math.PI / 2 - 0.25;
        spout.position.set(-0.24, 0.4, 0);
        const ladle = add(new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.03, 0.05, 6), mat('#9a7a58')));
        ladle.position.set(0.12, 0.33, 0.12);
        break;
      }
    }
    // Rest the object on the ground: whatever the geometry's shape, its lowest point ends up at
    // y = 0 (rocks sink in a little so they look set into the gravel, not dropped onto it).
    const box = new THREE.Box3().setFromObject(g);
    const sink = EMBED[o.type] || 0;
    for (const c of g.children) c.position.y -= box.min.y + sink;
    if (o.type === 'lantern') {
      const pool = new THREE.Mesh(this.poolGeo, this.poolMat);
      pool.position.y = 0.03;
      pool.renderOrder = 1;
      pool.raycast = () => {};
      pool.userData.noMerge = pool.userData.sharedGeo = true;
      g.add(pool);
    }
    mergeStatic(g); // one draw call per material for this object
    return g;
  }
}

/** How far (m) each object type sinks into the gravel. */
const EMBED = { rock: 0.05, boulder: 0.06, slab: 0.03, moss: 0.04, basin: 0.03, stone: -0.004 };

/** Flat things keep their thickness when resized: only their footprint changes. */
const FLAT = new Set(['stone']);
export const scaleFor = (o) => {
  const s = o.s || 1;
  return FLAT.has(o.type) ? [s, 1, s] : [s, s, s];
};
