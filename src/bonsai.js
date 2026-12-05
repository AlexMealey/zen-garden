import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';
import { mat, rngFor, range, faceShade, withSnow, disposeTree, clamp, mergeStatic } from './util.js';

export const LEAF_STYLES = { cloud: 'Cloud pads', maple: 'Maple', blossom: 'Blossom', pine: 'Pine' };
export const SEASON_LEAF = {
  cloud:   { spring: '#8dbd58', summer: '#4f8a3c', autumn: '#cf6a2c', winter: '#6b7050' },
  maple:   { spring: '#9ccc5e', summer: '#5d9a3e', autumn: '#c8372d', winter: '#7a4a2a' },
  blossom: { spring: '#f4b3c6', summer: '#6fa04a', autumn: '#d98a3a', winter: '#8a6a5a' },
  pine:    { spring: '#5c8f45', summer: '#3f7034', autumn: '#4f7536', winter: '#456a3c' },
};
export const POT_COLORS = ['#3f5a6b', '#7a3b2e', '#2d2d2d', '#c9b89a', '#4f6b4a', '#8c6f9a'];
const DECIDUOUS = new Set(['maple', 'blossom']);
const GOLDEN = 2.39996;
const PLINTH_H = 0.36;
const MAX_BEND = (75 * Math.PI) / 180;
const Y = new THREE.Vector3(0, 1, 0);

const qFrom = (yaw, tilt) => new THREE.Quaternion().setFromAxisAngle(Y, yaw)
  .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), tilt));

export class Bonsai {
  constructor(scene) {
    this.root = new THREE.Group();
    this.root.name = 'bonsai';
    scene.add(this.root);
    this.bark = mat('#6a4a36', { roughness: 0.95 }, 0.8);
    this.highlight = new THREE.MeshStandardMaterial({ color: '#c58b5a', emissive: '#7a4a20', emissiveIntensity: 0.6, flatShading: true });
    this.leafMat = withSnow(new THREE.MeshStandardMaterial({ color: '#4f8a3c', vertexColors: true, flatShading: true, roughness: 0.85, side: THREE.DoubleSide }), 0.9);
    this.proxyMat = new THREE.MeshBasicMaterial({ visible: false });
    this.potMat = mat('#3f5a6b', { roughness: 0.45 }, 1);
    this.potMat = this.potMat.clone(); // own instance, colour changes per tree
    withSnow(this.potMat, 1);
    this.proxies = [];
    this.byPath = new Map();
    this.foliage = [];
    this.selected = null;
    this.t = null;
    this.season = 'spring';
    this.live = [];     // per-branch meshes: used for picking/bending, shown only while shaping
    this.baked = [];    // merged copies (bark + leaves): what is normally drawn
    this.showLive = false;
    this.bare = false;
  }

  build(t) {
    this.t = t;
    const selPath = this.selected?.userData.path;
    disposeTree(this.root);
    this.root.clear();
    this.proxies = []; this.byPath.clear(); this.foliage = []; this.selected = null;
    this.root.position.set(t.x, 0, t.z);
    this.root.rotation.y = t.r || 0;

    this.buildBase(t);
    const potTop = this.potTop;
    const trunkBase = new THREE.Group();
    trunkBase.position.y = potTop - 0.02;
    trunkBase.userData.len = 0;
    this.root.add(trunkBase);
    this.trunk(trunkBase, 0, '0', t.thick);

    this.root.updateMatrixWorld(true);
    // Foliage pads stay roughly world-horizontal regardless of branch angle
    const q = new THREE.Quaternion();
    for (const f of this.foliage) {
      f.parent.getWorldQuaternion(q);
      const yaw = new THREE.Quaternion().setFromAxisAngle(Y, f.userData.yaw);
      f.quaternion.copy(q.invert()).multiply(this.root.getWorldQuaternion(new THREE.Quaternion())).multiply(yaw);
    }
    // Draw-call diet: the plinth/pot/moss never change, so merge them for good. The branches are
    // baked into one bark mesh and one leaf mesh; the per-branch meshes are kept (hidden) for
    // picking and are shown live only while a branch is selected for shaping.
    trunkBase.userData.noMerge = true;
    mergeStatic(this.root);
    this.live = [];
    trunkBase.traverse((o) => { if (o.isMesh && o.material.visible !== false) this.live.push(o); });
    this.baked = mergeStatic(trunkBase, { remove: false }).merged;
    for (const b of this.baked) {
      b.raycast = () => {};
      b.userData.isLeaf = b.material === this.leafMat;
    }
    this.showLive = false;
    this.setSeason(this.season);
    this.setPotColor(t.potColor);
    if (selPath && this.byPath.has(selPath)) this.select(this.byPath.get(selPath));
  }

  buildBase(t) {
    // Stone plinth
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.66, PLINTH_H, 7), mat('#8f8b84'));
    plinth.position.y = PLINTH_H / 2;
    plinth.castShadow = plinth.receiveShadow = true;
    plinth.userData.treePart = true;
    this.root.add(plinth);

    let pot, h;
    const pm = this.potMat;
    if (t.pot === 'round') {
      h = 0.22;
      pot = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.24, h, 10), pm);
    } else if (t.pot === 'oval') {
      h = 0.15;
      pot = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.31, h, 14), pm);
      pot.scale.set(1.35, 1, 0.95);
    } else {
      h = 0.16;
      pot = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.34, h, 4).rotateY(Math.PI / 4), pm);
      pot.scale.set(1.35, 1, 0.85);
    }
    pot.position.y = PLINTH_H + 0.03 + h / 2;
    pot.castShadow = pot.receiveShadow = true;
    // feet
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.04, 0.07), pm);
      const a = Math.PI / 4 + (i * Math.PI) / 2;
      f.position.set(Math.cos(a) * 0.28 * pot.scale.x, PLINTH_H + 0.02, Math.sin(a) * 0.2 * pot.scale.z);
      this.root.add(f);
    }
    const soil = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.02, 12), mat('#3d2e22'));
    const rr = t.pot === 'round' ? 0.27 : t.pot === 'oval' ? 0.33 : 0.33;
    soil.scale.set(rr * pot.scale.x * (t.pot === 'rect' ? 0.95 : 1), 1, rr * pot.scale.z * (t.pot === 'rect' ? 0.85 : 1));
    soil.position.y = PLINTH_H + 0.03 + h - 0.015;
    const moss = mat('#5f8a3e');
    const r = rngFor(t.seed, 'moss');
    for (let i = 0; i < 5; i++) {
      const m = new THREE.Mesh(new THREE.IcosahedronGeometry(range(r, 0.04, 0.08), 0), moss);
      m.scale.y = 0.4;
      const a = r() * Math.PI * 2, d = range(r, 0.08, 0.22);
      m.position.set(Math.cos(a) * d * pot.scale.x, soil.position.y + 0.01, Math.sin(a) * d * 0.7);
      this.root.add(m);
    }
    [pot, soil].forEach((m) => { m.userData.treePart = true; this.root.add(m); });
    this.potTop = soil.position.y;
  }

  /** Create a branch segment under `parent`, growing along local +Y. */
  branch(parent, path, len, r0, r1, baseQuat, attach = 1) {
    const g = new THREE.Group();
    g.position.y = (parent.userData.len || 0) * attach;
    const edit = this.t.edits[path];
    const eq = edit?.q ? new THREE.Quaternion(...edit.q) : new THREE.Quaternion();
    g.quaternion.copy(baseQuat).multiply(eq);
    g.userData = { path, len, r0, base: baseQuat.clone() };

    const geo = new THREE.CylinderGeometry(r1, r0, len, 6, 1);
    geo.translate(0, len / 2, 0);
    const mesh = new THREE.Mesh(geo, this.bark);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const joint = new THREE.Mesh(new THREE.IcosahedronGeometry(r0 * 1.02, 0), this.bark);
    joint.castShadow = true;
    const pg = new THREE.CylinderGeometry(Math.max(r1, 0.035) * 1.8, Math.max(r0, 0.035) * 1.8, len, 5);
    pg.translate(0, len / 2, 0);
    const proxy = new THREE.Mesh(pg, this.proxyMat);
    proxy.userData.branch = g;
    g.add(mesh, joint, proxy);
    g.userData.mesh = mesh;
    parent.add(g);
    this.proxies.push(proxy);
    this.byPath.set(path, g);
    return g;
  }

  trunk(parent, k, path, r0) {
    const t = this.t;
    const segs = 4;
    const rng = rngFor(t.seed, path);
    const H = t.height;
    const len = H * 0.27 * (1 - k * 0.07);
    const r1 = r0 * 0.74;
    const side = k % 2 ? 1 : -1;
    const tilt = (k === 0 ? 0.12 : 0.42) * t.curve * side * range(rng, 0.7, 1.3);
    const yaw = k * t.twist * 0.9 + range(rng, -0.3, 0.3);
    const g = this.branch(parent, path, len, r0, r1, qFrom(yaw, tilt));
    if (k < segs - 1 && !t.edits[path + '.0']?.p) this.trunk(g, k + 1, path + '.0', r1);

    const nSides = k === 0 ? 0 : k < segs - 1 ? 2 : 3;
    for (let s = 1; s <= nSides; s++) {
      const sp = path + '.' + s;
      if (t.edits[sp]?.p) continue;
      const yawS = (k * 2 + s) * GOLDEN + range(rng, -0.4, 0.4);
      const tiltS = (t.spread * Math.PI) / 180 * range(rng, 0.85, 1.15) + (k === segs - 1 && s === 3 ? -0.5 : 0);
      this.side(g, sp, 1, H * 0.34 * (1 - k * 0.12), r1 * 0.62, yawS, tiltS, range(rng, 0.55, 0.95));
    }
    this.grown(g, path, 1, len * 0.9, r1 * 0.6);
  }

  side(parent, path, level, len, r0, yaw, tilt, attach = 1) {
    const t = this.t;
    const rng = rngFor(t.seed, path);
    const r1 = r0 * 0.62;
    const droop = t.droop * 0.35 * level;
    const g = this.branch(parent, path, len, r0, r1, qFrom(yaw, tilt + droop), attach);
    if (level < t.depth) {
      const nl = level + 1;
      const cp = path + '.0';
      if (!t.edits[cp]?.p) this.side(g, cp, nl, len * 0.74, r1, range(rng, -0.5, 0.5) + t.twist * 0.8, range(rng, -0.25, 0.25) + t.droop * 0.15);
      const sp = path + '.1';
      if (rng() < 0.9 && !t.edits[sp]?.p) {
        this.side(g, sp, nl, len * 0.62, r1 * 0.85, (rng() < 0.5 ? 1 : -1) * range(rng, 1.3, 2.2), (t.spread * Math.PI) / 180 * 0.8, range(rng, 0.5, 0.9));
      }
      const sp2 = path + '.2';
      if (level < 3 && rng() < 0.45 && !t.edits[sp2]?.p) {
        this.side(g, sp2, nl, len * 0.55, r1 * 0.8, range(rng, 2.5, 3.8), (t.spread * Math.PI) / 180 * 0.7, range(rng, 0.4, 0.8));
      }
    } else {
      this.leaves(g, path, len);
    }
    this.grown(g, path, Math.min(level + 1, t.depth), len * 0.65, r1 * 0.85);
  }

  grown(g, path, level, len, r0) {
    const n = this.t.edits[path]?.g || 0;
    for (let j = 0; j < n; j++) {
      const gp = path + '.g' + j;
      if (this.t.edits[gp]?.p) continue;
      const rng = rngFor(this.t.seed, gp);
      this.side(g, gp, level, len, r0, rng() * Math.PI * 2, (this.t.spread * Math.PI) / 180 * range(rng, 0.7, 1.1), range(rng, 0.5, 0.95));
    }
  }

  leaves(g, path, len) {
    const t = this.t;
    const rng = rngFor(t.seed, 'leaf' + path);
    const style = t.leafStyle;
    const dens = t.density;
    const sz = t.pad * (0.75 + t.height * 0.25);
    const parts = [];
    if (style === 'maple') {
      const n = Math.round(26 * dens);
      for (let i = 0; i < n; i++) {
        const leaf = new THREE.CircleGeometry(0.035 * sz, 5).toNonIndexed();
        leaf.rotateX(range(rng, -1.8, -1.2)).rotateY(rng() * 6.3).rotateZ(range(rng, -0.4, 0.4));
        leaf.translate(range(rng, -0.2, 0.2) * sz, range(rng, -0.04, 0.12) * sz, range(rng, -0.2, 0.2) * sz);
        parts.push(faceShade(leaf, rng, [1, 1, 1], 0.35));
      }
    } else if (style === 'pine') {
      const n = Math.max(1, Math.round(2 * dens + rng()));
      for (let i = 0; i < n; i++) {
        const r = range(rng, 0.13, 0.2) * sz;
        const disc = new THREE.CylinderGeometry(r * 0.75, r, 0.07 * sz, 7).toNonIndexed();
        disc.translate(range(rng, -0.07, 0.07) * sz, i * 0.06 * sz, range(rng, -0.07, 0.07) * sz);
        parts.push(faceShade(disc, rng, [1, 1, 1], 0.25));
      }
    } else {
      const n = Math.max(2, Math.round((3 + rng() * 3) * dens));
      const blossom = style === 'blossom';
      for (let i = 0; i < n; i++) {
        const blob = new THREE.IcosahedronGeometry(range(rng, 0.08, 0.14) * sz, 0);
        blob.scale(1, 0.55, 1);
        blob.translate(range(rng, -0.16, 0.16) * sz, range(rng, -0.02, 0.06) * sz, range(rng, -0.16, 0.16) * sz);
        const tint = blossom && rng() < 0.35 ? [1.15, 1.15, 1.15] : [1, 1, 1];
        parts.push(faceShade(blob, rng, tint, 0.3));
      }
    }
    const geo = mergeGeometries(parts);
    parts.forEach((p) => p.dispose());
    const m = new THREE.Mesh(geo, this.leafMat);
    m.castShadow = true;
    m.receiveShadow = true;
    m.position.y = len;
    m.userData.yaw = rng() * Math.PI * 2;
    m.userData.style = style;
    g.add(m);
    this.foliage.push(m);
  }

  setSeason(season) {
    this.season = season;
    if (!this.t) return;
    const style = this.t.leafStyle;
    const color = this.t.leafColor || SEASON_LEAF[style][season];
    this.leafMat.color.set(color);
    this.bare = season === 'winter' && DECIDUOUS.has(style) && !this.t.leafColor;
    this.refreshVisibility();
  }

  refreshVisibility() {
    for (const m of this.live) m.visible = this.showLive && !(this.bare && this.foliage.includes(m));
    for (const m of this.baked) m.visible = !this.showLive && !(this.bare && m.userData.isLeaf);
  }

  setPotColor(c) { this.potMat.color.set(c); }

  // ---------- editing ----------
  pick(raycaster) {
    const hit = raycaster.intersectObjects(this.proxies, false)[0];
    return hit ? hit.object.userData.branch : null;
  }

  /** True when the ray hits the tree's base (plinth, pot or lower trunk). The canopy is see-through for
   *  taps so you can place things or rake behind the tree. */
  hitsTree(raycaster) {
    return raycaster.intersectObject(this.root, true)
      .some((h) => h.object.material.visible !== false && !this.foliage.includes(h.object) && h.point.y < this.potTop + 0.45);
  }

  select(g) {
    if (this.selected) this.selected.userData.mesh.material = this.bark;
    this.selected = g;
    if (g) g.userData.mesh.material = this.highlight;
    this.showLive = !!g;
    this.refreshVisibility();
  }

  /** Bend the selected branch so its tip points toward `worldPoint`. Returns true when changed. */
  bendToward(g, worldPoint) {
    const joint = g.getWorldPosition(new THREE.Vector3());
    const desired = worldPoint.clone().sub(joint);
    if (desired.lengthSq() < 1e-6) return false;
    desired.normalize();
    const wq = g.getWorldQuaternion(new THREE.Quaternion());
    const cur = Y.clone().applyQuaternion(wq);
    const rot = new THREE.Quaternion().setFromUnitVectors(cur, desired);
    const newWorld = rot.multiply(wq);
    const parentWQ = g.parent.getWorldQuaternion(new THREE.Quaternion());
    const newLocal = parentWQ.invert().multiply(newWorld);
    const base = g.userData.base;
    let delta = base.clone().invert().multiply(newLocal);
    const ang = 2 * Math.acos(clamp(Math.abs(delta.w), 0, 1));
    if (ang > MAX_BEND) delta = new THREE.Quaternion().slerp(delta, MAX_BEND / ang);
    g.quaternion.copy(base).multiply(delta);
    const path = g.userData.path;
    const e = (this.t.edits[path] = this.t.edits[path] || {});
    e.q = [delta.x, delta.y, delta.z, delta.w].map((v) => Math.round(v * 1000) / 1000);
    return true;
  }

  /** World point to drag toward: pointer ray intersected with a camera-facing plane through the branch joint. */
  dragPoint(g, raycaster, camera) {
    const joint = g.getWorldPosition(new THREE.Vector3());
    const tip = new THREE.Vector3(0, g.userData.len, 0).applyMatrix4(g.matrixWorld);
    const n = camera.getWorldDirection(new THREE.Vector3()).negate();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, tip);
    const p = raycaster.ray.intersectPlane(plane, new THREE.Vector3());
    return p && p.distanceTo(joint) > 0.02 ? p : null;
  }
}

export { PLINTH_H };
