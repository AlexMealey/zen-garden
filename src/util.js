import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';

/**
 * Merge the static meshes under `root` into one mesh per (material, shadow flags, seeThrough),
 * which cuts draw calls drastically. Subtrees whose root has `userData.noMerge` are left alone,
 * as are invisible-material meshes (picking proxies) and meshes with `userData.kind`.
 * With `remove: false` the originals are kept (and returned) so the caller can hide/show them.
 */
export function mergeStatic(root, { remove = true } = {}) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map();
  const sources = [];
  const m = new THREE.Matrix4();
  const visit = (o) => {
    if (o !== root && o.userData.noMerge) return;
    if (o.isMesh && o !== root && o.visible && !Array.isArray(o.material) && o.material.visible !== false && !o.userData.kind) {
      const mt = o.material;
      const seeThrough = !!o.userData.seeThrough;
      const key = `${mt.uuid}|${o.castShadow}|${o.receiveShadow}|${seeThrough}`;
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      g.applyMatrix4(m.multiplyMatrices(inv, o.matrixWorld));
      const keep = ['position', 'normal', mt.vertexColors && 'color', mt.map && 'uv', mt.userData.sway && 'aSway'];
      for (const name of Object.keys(g.attributes)) if (!keep.includes(name)) g.deleteAttribute(name);
      if (!g.attributes.normal) g.computeVertexNormals();
      if (mt.vertexColors && !g.attributes.color) {
        g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3));
      }
      if (!buckets.has(key)) buckets.set(key, { mt, cast: o.castShadow, recv: o.receiveShadow, seeThrough, geos: [] });
      buckets.get(key).geos.push(g);
      sources.push(o);
    }
    for (const c of o.children) visit(c);
  };
  visit(root);
  if (remove) for (const o of sources) { o.removeFromParent(); if (!o.userData.sharedGeo) o.geometry.dispose(); }
  const merged = [];
  for (const b of buckets.values()) {
    const geo = mergeGeometries(b.geos);
    b.geos.forEach((g) => g.dispose());
    if (!geo) continue;
    const mesh = new THREE.Mesh(geo, b.mt);
    mesh.castShadow = b.cast;
    mesh.receiveShadow = b.recv;
    if (b.seeThrough) mesh.userData.seeThrough = true;
    root.add(mesh);
    merged.push(mesh);
  }
  return { merged, sources };
}

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export const rngFor = (seed, key) => mulberry32(hashStr(seed + ':' + key));
export const range = (rng, a, b) => a + (b - a) * rng();

/** Uniforms shared by every material (snow cover, time). */
export const globalUniforms = { uSnow: { value: 0 }, uTime: { value: 0 } };

const SNOW_PARS = 'uniform float uSnow;\nuniform float uSnowStrength;\n';
const SNOW_APPLY = `
  {
    vec3 snowN = inverseTransformDirection( normal, viewMatrix );
    float snowAmt = uSnow * uSnowStrength * smoothstep( 0.25, 0.8, snowN.y );
    diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.93, 0.95, 0.99 ), snowAmt );
  }`;

/**
 * Patch a built-in lit material so upward-facing surfaces get snow when uSnow > 0.
 * `extra` may add more fragment code after the map is sampled.
 */
export function withSnow(material, strength = 1, extra = null) {
  material.onBeforeCompile = (sh) => {
    sh.uniforms.uSnow = globalUniforms.uSnow;
    sh.uniforms.uSnowStrength = { value: strength };
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + SNOW_PARS + (extra?.pars || ''))
      .replace('#include <map_fragment>', '#include <map_fragment>\n' + (extra?.afterMap || ''))
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + SNOW_APPLY);
  };
  material.customProgramCacheKey = () => 'snow' + (extra ? extra.key : '');
  return material;
}

const matCache = new Map();
/** Cached flat-shaded standard material with snow support. */
export function mat(color, opts = {}, snow = 1) {
  const key = color + JSON.stringify(opts) + snow;
  if (matCache.has(key)) return matCache.get(key);
  const m = withSnow(new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.92, metalness: 0, ...opts }), snow);
  matCache.set(key, m);
  return m;
}

/** A lumpy low-poly rock geometry; vertices jittered by position so faces stay closed. */
export function rockGeometry(seed, detail = 0, squash = 0.62, amount = 0.28) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const r = rngFor(seed, `${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`);
    const k = 1 - amount / 2 + r() * amount;
    v.multiplyScalar(k);
    v.y *= squash;
    if (v.y < -0.15) v.y = -0.15 - (v.y + 0.15) * 0.2; // flattish base
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/** Add a per-vertex colour attribute with random brightness per face (for foliage variation). */
export function faceShade(geo, rng, base = [1, 1, 1], spread = 0.22) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 3) {
    const k = 1 - spread / 2 + rng() * spread;
    for (let j = 0; j < 3; j++) {
      c[(i + j) * 3] = base[0] * k; c[(i + j) * 3 + 1] = base[1] * k; c[(i + j) * 3 + 2] = base[2] * k;
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}

export function disposeTree(obj) {
  obj.traverse((o) => { if (o.geometry && !o.userData.sharedGeo) o.geometry.dispose(); });
}

export const fmtHour = (h) => {
  const hh = Math.floor(h) % 24, mm = Math.floor((h % 1) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
};
