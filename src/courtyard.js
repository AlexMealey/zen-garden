import * as THREE from 'three';
import { HALF } from './layout.js';
import { mat, rockGeometry, rngFor, range, withSnow, mergeStatic } from './util.js';

const SEASON_GROUND = { spring: '#86a35c', summer: '#6f9448', autumn: '#a39a52', winter: '#8e9478' };
const SEASON_TREES = {
  spring: ['#7fa65a', '#e6b5c4', '#6d9a4c'],
  summer: ['#4f8a3c', '#5e9445', '#467d36'],
  autumn: ['#d07a35', '#c9472f', '#d9a441'],
  winter: ['#7a6e5f', '#867a6a', '#6f6658'],
};

export class Courtyard {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    const g = this.group;

    // Outer ground beyond the walls
    this.groundMat = withSnow(new THREE.MeshStandardMaterial({ color: SEASON_GROUND.spring, roughness: 1, flatShading: true }), 1);
    const og = new THREE.Shape();
    og.absarc(0, 0, 90, 0, Math.PI * 2, false);
    const sq = new THREE.Path();
    const q = HALF + 0.1;
    sq.moveTo(-q, -q); sq.lineTo(-q, q); sq.lineTo(q, q); sq.lineTo(q, -q); sq.closePath();
    og.holes.push(sq);
    const outer = new THREE.Mesh(new THREE.ShapeGeometry(og, 24).rotateX(-Math.PI / 2), this.groundMat);
    outer.position.y = -0.02;
    outer.receiveShadow = true;
    g.add(outer);

    // Walls: plaster with dark wooden base and a tiled cap
    const plaster = mat('#ebe3d2', { roughness: 0.95 }, 0);
    const wood = mat('#5d4636');
    const roof = mat('#4b5058', { roughness: 0.7 }, 1.2);
    const W = HALF + 0.3, H = 1.15, T = 0.3;
    const roofShape = new THREE.Shape([new THREE.Vector2(-0.34, 0), new THREE.Vector2(0.34, 0), new THREE.Vector2(0, 0.2)]);
    const addWall = (len, x, z, rotY) => {
      const w = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(len, H, T), plaster);
      body.position.y = H / 2;
      const base = new THREE.Mesh(new THREE.BoxGeometry(len + 0.02, 0.28, T + 0.04), wood);
      base.position.y = 0.14;
      const capGeo = new THREE.ExtrudeGeometry(roofShape, { depth: len + 0.4, bevelEnabled: false });
      capGeo.translate(0, 0, -(len + 0.4) / 2);
      capGeo.rotateY(Math.PI / 2);
      const cap = new THREE.Mesh(capGeo, roof);
      cap.position.y = H;
      // posts
      for (let i = 0; i <= 4; i++) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, H, T + 0.06), wood);
        post.position.set(-len / 2 + (len / 4) * i, H / 2, 0);
        w.add(post);
      }
      w.add(body, base, cap);
      w.position.set(x, 0, z);
      w.rotation.y = rotY;
      w.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      g.add(w);
    };
    addWall(2 * W, 0, -W, 0);
    addWall(2 * W, -W, 0, Math.PI / 2);
    addWall(2 * W, W, 0, Math.PI / 2);

    // Engawa (wooden deck) along the front edge
    const deck = new THREE.Group();
    const boardMats = [mat('#a07c58'), mat('#97734f'), mat('#a8845f')];
    for (let i = 0; i < 7; i++) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(2 * W + 0.3, 0.06, 0.17), boardMats[i % 3]);
      b.position.set(0, 0.34, HALF + 0.2 + i * 0.185);
      b.receiveShadow = true; b.castShadow = true;
      deck.add(b);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(2 * W + 0.3, 0.3, 0.14), wood);
    beam.position.set(0, 0.16, HALF + 0.15);
    deck.add(beam);
    for (let i = -3; i <= 3; i++) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.32, 0.12), wood);
      post.position.set(i * 1.7, 0.16, HALF + 1.3);
      deck.add(post);
    }
    g.add(deck);

    // Dark pebble border along the inner wall edges
    const border = mat('#77716a');
    const bw = 0.22;
    const strips = [
      [2 * HALF, bw, 0, -HALF + bw / 2], [2 * HALF, bw, 0, HALF - bw / 2],
      [bw, 2 * HALF, -HALF + bw / 2, 0], [bw, 2 * HALF, HALF - bw / 2, 0],
    ];
    for (const [sx, sz, x, z] of strips) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(sx, 0.05, sz), border);
      m.position.set(x, 0.02, z);
      m.receiveShadow = true;
      g.add(m);
    }

    // Background: trees and hills outside the walls
    this.treeMats = SEASON_TREES.spring.map((c) => withSnow(new THREE.MeshStandardMaterial({ color: c, flatShading: true, roughness: 0.9 }), 1));
    const pine = mat('#3f6a43');
    const trunk = mat('#5a4535');
    const rng = rngFor(3, 'bg');
    for (let i = 0; i < 34; i++) {
      const a = (i / 34) * Math.PI * 2 + range(rng, -0.08, 0.08);
      const rad = range(rng, 10.5, 18);
      const x = Math.cos(a) * rad, z = Math.sin(a) * rad;
      if (z > 6 && Math.abs(x) < 7) continue; // keep the front open
      const t = new THREE.Group();
      const s = range(rng, 0.7, 1.15);
      if (rng() < 0.4) {
        const c = new THREE.Mesh(new THREE.ConeGeometry(0.9, 3.2, 6), pine);
        c.position.y = 2.2;
        const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 0.8, 5), trunk);
        tr.position.y = 0.4;
        t.add(c, tr);
      } else {
        const c = new THREE.Mesh(rockGeometry(i * 7 + 1, 1, 0.85, 0.25), this.treeMats[i % 3]);
        c.scale.setScalar(1.3);
        c.position.y = 1.95; // crown base (~0.2 below centre) overlaps the 1.8 m trunk top
        const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 1.8, 5), trunk);
        tr.position.y = 0.9;
        t.add(c, tr);
      }
      t.scale.setScalar(s);
      t.position.set(x, 0, z);
      t.rotation.y = rng() * 6;
      t.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      g.add(t);
    }
    const hillMat = mat('#7d9a86', { roughness: 1 }, 0.8);
    const hillMat2 = mat('#91a996', { roughness: 1 }, 0.8);
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const rad = range(rng, 38, 55);
      const h = new THREE.Mesh(rockGeometry(100 + i, 1, 0.5, 0.35), i % 2 ? hillMat : hillMat2);
      h.scale.set(range(rng, 10, 18), range(rng, 8, 16), range(rng, 10, 18));
      h.position.set(Math.cos(a) * rad, -1, Math.sin(a) * rad);
      g.add(h);
    }
    // Everything here is static: one draw call per material instead of one per piece.
    mergeStatic(g);
    // Nothing here ever moves: compute transforms once and skip them in every frame's matrix update.
    g.traverse((o) => { o.updateMatrix(); o.matrixAutoUpdate = false; });
  }

  setSeason(season) {
    this.groundMat.color.set(SEASON_GROUND[season]);
    SEASON_TREES[season].forEach((c, i) => this.treeMats[i].color.set(c));
  }
}
