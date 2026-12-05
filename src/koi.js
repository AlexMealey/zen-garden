import * as THREE from 'three';
import { mulberry32, range } from './util.js';
import { pondRadiusAt, pondAt } from './waterlayout.js';

const PATTERNS = {
  kohaku: { base: '#f5f0e6', spots: ['#d8452b'] },
  showa:  { base: '#26262a', spots: ['#d8452b', '#f5f0e6'] },
  ogon:   { base: '#e8b33c', spots: ['#f3cf6a'] },
  tancho: { base: '#f5f0e6', spots: [], head: '#d8452b' },
  asagi:  { base: '#7d93a3', spots: ['#d86a3a'] },
};
const MIXED = ['kohaku', 'showa', 'ogon', 'tancho', 'kohaku', 'asagi', 'ogon', 'kohaku', 'showa', 'tancho'];
const DEPTH = -0.24;

function fishGeometry(pattern, rng) {
  const g = new THREE.SphereGeometry(1, 9, 6).toNonIndexed();
  g.scale(0.055, 0.042, 0.17);
  const p = g.attributes.position;
  // taper the tail end
  for (let i = 0; i < p.count; i++) {
    const z = p.getZ(i);
    if (z < 0) { const k = 1 + (z / 0.17) * 0.55; p.setX(i, p.getX(i) * k); p.setY(i, p.getY(i) * k); }
  }
  const P = PATTERNS[pattern];
  const base = new THREE.Color(P.base);
  const spots = P.spots.map((c) => new THREE.Color(c));
  const centers = spots.length ? Array.from({ length: 4 }, () => ({ z: range(rng, -0.12, 0.14), x: range(rng, -0.04, 0.04), c: spots[Math.floor(rng() * spots.length)], r: range(rng, 0.04, 0.07) })) : [];
  const head = P.head ? new THREE.Color(P.head) : null;
  const col = new Float32Array(p.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i += 3) {
    // per-face colour using the face centroid
    const cx = (p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3;
    const cy = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3;
    const cz = (p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3;
    c.copy(base);
    if (cy > -0.01) {
      for (const s of centers) if (Math.hypot(cx - s.x, cz - s.z) < s.r) c.copy(s.c);
      if (head && Math.hypot(cx, cz - 0.1) < 0.035) c.copy(head);
    }
    const k = 0.9 + rng() * 0.2;
    for (let j = 0; j < 3; j++) { col[(i + j) * 3] = c.r * k; col[(i + j) * 3 + 1] = c.g * k; col[(i + j) * 3 + 2] = c.b * k; }
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/** Swim limit (from the pond centre) in direction of (x, z), local to the pond. */
const swimR = (p, x, z) => Math.max(0.2, pondRadiusAt(p, Math.atan2(z, x)) - 0.28);

export class Koi {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.schools = new Map(); // pond id -> { key, group, fish, pellets, pond }
    this.pelletGeo = new THREE.IcosahedronGeometry(0.014, 0);
    this.pelletMat = new THREE.MeshStandardMaterial({ color: '#b07a3a', flatShading: true });
    this.bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.55 });
    this.finMat = new THREE.MeshStandardMaterial({ color: '#f3ece0', transparent: true, opacity: 0.75, side: THREE.DoubleSide, flatShading: true });
  }

  /** One school per pond; each follows its pond (fish positions are relative to the pond centre). */
  apply(w) {
    this.data = w;
    const seen = new Set();
    for (const p of w.ponds) {
      seen.add(p.id);
      let sc = this.schools.get(p.id);
      if (!sc) {
        sc = { key: '', group: new THREE.Group(), fish: [], pellets: [], pond: p };
        this.group.add(sc.group);
        this.schools.set(p.id, sc);
      }
      sc.pond = p;
      sc.group.position.set(p.x, 0, p.z);
      const key = p.koi + p.koiStyle;
      if (key !== sc.key) { sc.key = key; this.stock(sc, p); }
      for (const f of sc.fish) { // a reshaped pond may leave fish outside: bring them back in
        const lim = swimR(p, f.x, f.z), r = Math.hypot(f.x, f.z);
        if (r > lim) { f.x *= lim / r; f.z *= lim / r; }
      }
    }
    for (const [id, sc] of [...this.schools]) {
      if (seen.has(id)) continue;
      sc.group.traverse((o) => { if (o.geometry && o.geometry !== this.pelletGeo) o.geometry.dispose(); });
      sc.group.removeFromParent();
      this.schools.delete(id);
    }
  }

  stock(sc, w) {
    for (const f of sc.fish) { f.mesh.traverse((o) => o.geometry?.dispose()); sc.group.remove(f.mesh); }
    sc.fish = [];
    const rng = mulberry32(77 + (w.id === 1 ? 0 : w.id * 13));
    for (let i = 0; i < w.koi; i++) {
      const pattern = w.koiStyle === 'mixed' ? MIXED[i % MIXED.length] : w.koiStyle;
      const m = new THREE.Group();
      const body = new THREE.Mesh(fishGeometry(pattern, rng), this.bodyMat);
      body.castShadow = false;
      const tail = new THREE.Group();
      tail.position.z = -0.15;
      const tg = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.05, -0.1), new THREE.Vector3(0, -0.05, -0.1)]);
      tg.computeVertexNormals();
      tail.add(new THREE.Mesh(tg, this.finMat));
      const finG = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.06, -0.01, -0.03), new THREE.Vector3(0.0, -0.005, -0.05)]);
      finG.computeVertexNormals();
      const finL = new THREE.Mesh(finG, this.finMat); finL.position.set(0.04, -0.02, 0.06);
      const finR = finL.clone(); finR.scale.x = -1; finR.position.x = -0.04;
      m.add(body, tail, finL, finR);
      const s = range(rng, 0.8, 1.25);
      m.scale.setScalar(s);
      const a = rng() * Math.PI * 2, d = rng() * swimR(w, Math.cos(a), Math.sin(a));
      const f = {
        mesh: m, tail, x: Math.cos(a) * d, z: Math.sin(a) * d, heading: rng() * Math.PI * 2,
        speed: range(rng, 0.12, 0.2), target: null, retarget: 0, phase: rng() * 6, depth: DEPTH + range(rng, -0.08, 0.06),
      };
      m.position.set(f.x, f.depth, f.z);
      sc.group.add(m);
      sc.fish.push(f);
    }
  }

  /** Drop food at (x, z): it goes to the pond under that point. */
  feed(x, z, waterY) {
    const p = pondAt(this.data, x, z, 0.1);
    const sc = p && this.schools.get(p.id);
    if (!sc) return;
    for (let i = 0; i < 6; i++) {
      const pe = new THREE.Mesh(this.pelletGeo, this.pelletMat);
      let lx = x - p.x + (Math.random() - 0.5) * 0.25, lz = z - p.z + (Math.random() - 0.5) * 0.25;
      const d = Math.hypot(lx, lz), max = pondRadiusAt(p, Math.atan2(lz, lx)) - 0.12;
      if (d > max) { lx *= max / d; lz *= max / d; }
      pe.position.set(lx, waterY + 0.01, lz);
      pe.userData.age = 0;
      sc.group.add(pe);
      sc.pellets.push(pe);
    }
  }

  update(dt, t, water) {
    for (const sc of this.schools.values()) this.updateSchool(sc, dt, t, water);
  }

  updateSchool(sc, dt, t, water) {
    const p = sc.pond, pellets = sc.pellets;
    for (const pe of pellets) {
      pe.userData.age += dt;
      pe.position.y = water.surfaceY() + 0.006 + Math.sin(t * 2 + pe.id) * 0.002 - Math.max(0, pe.userData.age - 12) * 0.02;
    }
    for (let i = pellets.length - 1; i >= 0; i--) {
      if (pellets[i].userData.age > 22 || pellets[i].userData.eaten) { sc.group.remove(pellets[i]); pellets.splice(i, 1); }
    }

    for (const f of sc.fish) {
      let tx, tz, urgency = 0;
      // nearest pellet
      let best = null, bd = 1e9;
      for (const pe of pellets) {
        const d = Math.hypot(pe.position.x - f.x, pe.position.z - f.z);
        if (d < bd) { bd = d; best = pe; }
      }
      if (best && bd < 2.2) {
        tx = best.position.x; tz = best.position.z; urgency = 1;
        if (bd < 0.07) {
          best.userData.eaten = true;
          water.addRipple(p.x + best.position.x, p.z + best.position.z, 0.12); // tiny nibble ring
        }
      } else {
        f.retarget -= dt;
        if (!f.target || f.retarget <= 0 || Math.hypot(f.target[0] - f.x, f.target[1] - f.z) < 0.15) {
          const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * swimR(p, Math.cos(a), Math.sin(a));
          f.target = [Math.cos(a) * d, Math.sin(a) * d];
          f.retarget = 4 + Math.random() * 6;
        }
        [tx, tz] = f.target;
      }
      let desired = Math.atan2(tx - f.x, tz - f.z);
      // separation
      for (const o of sc.fish) {
        if (o === f) continue;
        const dx = f.x - o.x, dz = f.z - o.z, d = Math.hypot(dx, dz);
        if (d < 0.25 && d > 0.001) desired += Math.sign(Math.sin(Math.atan2(dx, dz) - desired)) * 0.3 * (1 - d / 0.25);
      }
      // stay inside
      const lim = swimR(p, f.x, f.z);
      if (Math.hypot(f.x, f.z) > lim * 0.92) desired = Math.atan2(-f.x, -f.z);
      const diff = Math.atan2(Math.sin(desired - f.heading), Math.cos(desired - f.heading));
      const turn = (urgency ? 2.4 : 1.1) * dt;
      f.heading += Math.max(-turn, Math.min(turn, diff));
      const sp = f.speed * (urgency ? 2.4 : 1) * (0.85 + 0.15 * Math.sin(t * 0.7 + f.phase));
      f.x += Math.sin(f.heading) * sp * dt;
      f.z += Math.cos(f.heading) * sp * dt;
      const rr = Math.hypot(f.x, f.z), lim2 = swimR(p, f.x, f.z);
      if (rr > lim2) { f.x *= lim2 / rr; f.z *= lim2 / rr; }
      const targetDepth = urgency && bd < 0.5 ? water.surfaceY() - 0.06 : f.depth;
      const m = f.mesh;
      m.position.set(f.x, m.position.y + (targetDepth - m.position.y) * Math.min(1, dt * 2), f.z);
      const wag = Math.sin(t * (6 + sp * 25) + f.phase);
      m.rotation.y = f.heading + wag * 0.06;
      f.tail.rotation.y = wag * 0.5;
    }
  }
}
