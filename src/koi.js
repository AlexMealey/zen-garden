import * as THREE from 'three';
import { POND } from './layout.js';
import { mulberry32, range } from './util.js';

const PATTERNS = {
  kohaku: { base: '#f5f0e6', spots: ['#d8452b'] },
  showa:  { base: '#26262a', spots: ['#d8452b', '#f5f0e6'] },
  ogon:   { base: '#e8b33c', spots: ['#f3cf6a'] },
  tancho: { base: '#f5f0e6', spots: [], head: '#d8452b' },
  asagi:  { base: '#7d93a3', spots: ['#d86a3a'] },
};
const MIXED = ['kohaku', 'showa', 'ogon', 'tancho', 'kohaku', 'asagi', 'ogon', 'kohaku', 'showa', 'tancho'];
const SWIM_R = POND.r - 0.28;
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

export class Koi {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.fish = [];
    this.pellets = [];
    this.pelletGeo = new THREE.IcosahedronGeometry(0.014, 0);
    this.pelletMat = new THREE.MeshStandardMaterial({ color: '#b07a3a', flatShading: true });
    this.bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.55 });
    this.finMat = new THREE.MeshStandardMaterial({ color: '#f3ece0', transparent: true, opacity: 0.75, side: THREE.DoubleSide, flatShading: true });
    this.key = '';
  }

  apply(w) {
    const key = w.koi + w.koiStyle;
    if (key === this.key) return;
    this.key = key;
    for (const f of this.fish) { f.mesh.traverse((o) => o.geometry?.dispose()); this.group.remove(f.mesh); }
    this.fish = [];
    const rng = mulberry32(77);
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
      const a = rng() * Math.PI * 2, d = rng() * SWIM_R;
      const f = {
        mesh: m, tail, x: Math.cos(a) * d, z: Math.sin(a) * d, heading: rng() * Math.PI * 2,
        speed: range(rng, 0.12, 0.2), target: null, retarget: 0, phase: rng() * 6, depth: DEPTH + range(rng, -0.08, 0.06),
      };
      m.position.set(POND.x + f.x, f.depth, POND.z + f.z);
      this.group.add(m);
      this.fish.push(f);
    }
  }

  feed(x, z, waterY) {
    for (let i = 0; i < 6; i++) {
      const p = new THREE.Mesh(this.pelletGeo, this.pelletMat);
      const lx = x - POND.x + (Math.random() - 0.5) * 0.25, lz = z - POND.z + (Math.random() - 0.5) * 0.25;
      const d = Math.hypot(lx, lz), max = POND.r - 0.12;
      const k = d > max ? max / d : 1;
      p.position.set(POND.x + lx * k, waterY + 0.01, POND.z + lz * k);
      p.userData.age = 0;
      this.group.add(p);
      this.pellets.push(p);
    }
  }

  update(dt, t, water) {
    const pellets = this.pellets;
    for (const p of pellets) {
      p.userData.age += dt;
      p.position.y = water.surfaceY() + 0.006 + Math.sin(t * 2 + p.id) * 0.002 - Math.max(0, p.userData.age - 12) * 0.02;
    }
    for (let i = pellets.length - 1; i >= 0; i--) {
      if (pellets[i].userData.age > 22 || pellets[i].userData.eaten) { this.group.remove(pellets[i]); pellets.splice(i, 1); }
    }

    for (const f of this.fish) {
      let tx, tz, urgency = 0;
      // nearest pellet
      let best = null, bd = 1e9;
      for (const p of pellets) {
        const d = Math.hypot(p.position.x - POND.x - f.x, p.position.z - POND.z - f.z);
        if (d < bd) { bd = d; best = p; }
      }
      if (best && bd < 2.2) {
        tx = best.position.x - POND.x; tz = best.position.z - POND.z; urgency = 1;
        if (bd < 0.07) {
          best.userData.eaten = true;
          water.addRipple(best.position.x, best.position.z, 0.12); // tiny nibble ring
        }
      } else {
        f.retarget -= dt;
        if (!f.target || f.retarget <= 0 || Math.hypot(f.target[0] - f.x, f.target[1] - f.z) < 0.15) {
          const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * SWIM_R;
          f.target = [Math.cos(a) * d, Math.sin(a) * d];
          f.retarget = 4 + Math.random() * 6;
        }
        [tx, tz] = f.target;
      }
      let desired = Math.atan2(tx - f.x, tz - f.z);
      // separation
      for (const o of this.fish) {
        if (o === f) continue;
        const dx = f.x - o.x, dz = f.z - o.z, d = Math.hypot(dx, dz);
        if (d < 0.25 && d > 0.001) desired += Math.sign(Math.sin(Math.atan2(dx, dz) - desired)) * 0.3 * (1 - d / 0.25);
      }
      // stay inside
      const r = Math.hypot(f.x, f.z);
      if (r > SWIM_R * 0.92) desired = Math.atan2(-f.x, -f.z);
      let diff = Math.atan2(Math.sin(desired - f.heading), Math.cos(desired - f.heading));
      const turn = (urgency ? 2.4 : 1.1) * dt;
      f.heading += Math.max(-turn, Math.min(turn, diff));
      const sp = f.speed * (urgency ? 2.4 : 1) * (0.85 + 0.15 * Math.sin(t * 0.7 + f.phase));
      f.x += Math.sin(f.heading) * sp * dt;
      f.z += Math.cos(f.heading) * sp * dt;
      const rr = Math.hypot(f.x, f.z);
      if (rr > SWIM_R) { f.x *= SWIM_R / rr; f.z *= SWIM_R / rr; }
      const targetDepth = urgency && bd < 0.5 ? water.surfaceY() - 0.06 : f.depth;
      const m = f.mesh;
      m.position.set(POND.x + f.x, m.position.y + (targetDepth - m.position.y) * Math.min(1, dt * 2), POND.z + f.z);
      const wag = Math.sin(t * (6 + sp * 25) + f.phase);
      m.rotation.y = f.heading + wag * 0.06;
      f.tail.rotation.y = wag * 0.5;
    }
  }
}
