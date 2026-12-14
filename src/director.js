// Auto camera: a slow, endless sequence of drifting "shots" around the garden.
// Each shot is a pose function of k in [0,1+]; consecutive shots cross-fade while
// both keep moving, so there are no cuts and no sudden stops.
import * as THREE from 'three';
import { HALF, CATALOG, footprint } from './layout.js';
import { pondMaxR } from './waterlayout.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** Orbit-style shot: camera circles `c` at radius r, height h, sweeping `sweep` radians. */
function orbit(c, r, h, a0, sweep, targetY, rise = 0) {
  return (k) => {
    const a = a0 + sweep * k;
    return { pos: V(c.x + Math.sin(a) * r, h + rise * k, c.z + Math.cos(a) * r), target: V(c.x, targetY, c.z) };
  };
}
/** Straight glide from p0 to p1 while the look-at point moves from t0 to t1. */
function glide(p0, p1, t0, t1) {
  return (k) => ({ pos: p0.clone().lerp(p1, k), target: t0.clone().lerp(t1, k) });
}

export class Director {
  constructor(app) {
    this.app = app;
    this.active = false;
    this.cur = null;   // { kind, dur, at, t }
    this.prev = null;
    this.blend = 6;    // seconds of cross-fade between shots
    this.lastKind = '';
    this.pose = { pos: V(0, 0, 0), target: V(0, 0, 0) };

    // Any real drag or scroll on the canvas hands control back to the user.
    const canvas = app.canvas;
    canvas.addEventListener('pointerdown', (e) => { this.press = { x: e.clientX, y: e.clientY }; });
    canvas.addEventListener('pointermove', (e) => {
      if (this.active && this.press && e.buttons && Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > 8) this.stop(true);
    });
    window.addEventListener('pointerup', () => { this.press = null; });
    canvas.addEventListener('wheel', () => { if (this.active) this.stop(true); }, { passive: true });
  }

  start() {
    if (this.active) return;
    const { camera, controls } = this.app;
    this.active = true;
    controls.enabled = false;
    // Start by easing away from wherever the camera is now.
    const here = { pos: camera.position.clone(), target: controls.target.clone() };
    this.prev = { at: () => ({ pos: here.pos.clone(), target: here.target.clone() }), dur: 1, t: 0 };
    this.cur = this.makeShot();
    this.cur.t = 0;
    this.app.onDrift?.(true);
  }

  stop(byUser = false) {
    if (!this.active) return;
    this.active = false;
    this.app.controls.enabled = true;
    this.app.onDrift?.(false, byUser);
  }

  toggle() { this.active ? this.stop() : this.start(); }

  /** Skip to the next shot (cross-fading from the current one). */
  next() {
    if (!this.active) return;
    this.prev = this.cur;
    this.cur = this.makeShot();
    this.cur.t = 0;
  }

  update(dt) {
    if (!this.active) return;
    const cur = this.cur;
    cur.t += dt;
    if (this.prev) this.prev.t += dt;
    if (cur.t >= cur.dur) { this.next(); return this.update(0); }

    const a = cur.at(cur.t / cur.dur);
    let pos = a.pos, target = a.target;
    if (this.prev) {
      const b = Math.min(1, cur.t / this.blend);
      if (b >= 1) this.prev = null;
      else {
        const p = this.prev.at(this.prev.t / this.prev.dur); // the old shot keeps moving while it fades out
        const e = easeInOut(b);
        pos = p.pos.lerp(pos, e);
        target = p.target.lerp(target, e);
      }
    }
    const { camera, controls } = this.app;
    camera.position.copy(pos);
    controls.target.copy(target);
    camera.lookAt(target);
  }

  // ---------- shot selection ----------
  makeShot() {
    const s = this.app.store.s;
    const len = s.settings.drift?.len || 20;
    const night = this.app.env?.night || 0;
    const lanterns = s.objects.filter((o) => o.type === 'lantern');
    const features = s.objects.filter((o) => ['rock', 'boulder', 'maple', 'bamboo', 'shrub', 'basin', 'bridge'].includes(o.type));
    const t = s.tree;
    const treeTop = 0.95 + t.height * 0.35;
    const ponds = s.water.ponds, paths = this.app.water.paths;
    const pond = pick(ponds.length ? ponds : [null]);
    const fishy = ponds.filter((p) => p.koi > 0);
    const animals = [...(this.app.animals?.agents.values() || [])].filter((a) => !a.held);
    const path = pick(paths.length ? paths : [null]);
    // point and tangent along a stream path at u in [0, 1]
    const along = (u) => {
      const i = Math.min(path.pts.length - 1, Math.max(0, Math.round(u * (path.pts.length - 1))));
      return { p: path.pts[i], t: path.tan[i] };
    };

    // [kind, weight, builder] — builders return { at, dur } or null
    const kinds = [
      ['wide', 3, () => {
        const a0 = rand(-1.1, 1.1), sweep = rand(0.35, 0.6) * (Math.random() < 0.5 ? -1 : 1);
        return { at: orbit(V(0.4, 0, 0.4), rand(9, 11), rand(4.5, 6.5), a0, sweep, 0.3), dur: len * 1.25 };
      }],
      ['overhead', 1, () => ({ at: orbit(V(0.2, 0, 0.4), 2.3, rand(11, 12.5), rand(0, 6.3), rand(0.4, 0.6), 0), dur: len })],
      ['tree', 3, () => ({ at: orbit(V(t.x, 0, t.z), rand(2.5, 3.3), rand(1.4, 2.3), rand(0, 6.3), rand(0.5, 0.9) * (Math.random() < 0.5 ? -1 : 1), treeTop), dur: len * 1.1 })],
      ['pond', pond ? 2 : 0, () => {
        const k = Math.max(1, pondMaxR(pond) / 1.35);
        return { at: orbit(V(pond.x, 0, pond.z), rand(2.0, 2.6) * k, rand(1.2, 1.7) * Math.sqrt(k), rand(0, 6.3), rand(0.35, 0.55), -0.15, -0.2), dur: len };
      }],
      ['koi', fishy.length ? 1.5 : 0, () => {
        const p = pick(fishy);
        return { at: orbit(V(p.x, 0, p.z), 0.4, rand(2.3, 2.8), rand(0, 6.3), rand(0.6, 1.0), -0.25), dur: len * 0.8 };
      }],
      ['stream', path ? 1.5 : 0, () => {
        const u0 = rand(0.1, 0.3), side = Math.random() < 0.5 ? -1 : 1;
        return {
          at: (k) => {
            const u = Math.min(0.98, u0 + 0.45 * k);
            const { p, t: tg } = along(u), ahead = along(Math.min(1, u + 0.15)).p;
            return { pos: V(p[0] - tg[1] * 1.7 * side - tg[0] * 1.0, 1.55, p[1] + tg[0] * 1.7 * side - tg[1] * 1.0), target: V(ahead[0], 0.05, ahead[1]) };
          },
          dur: len,
        };
      }],
      ['glide', 2, () => {
        const a = rand(0, Math.PI * 2), d = rand(2.5, 3.8), h = rand(0.7, 1.1);
        const p0 = V(Math.cos(a) * d, h, Math.sin(a) * d), p1 = V(-Math.cos(a) * d * 0.4, h + 0.2, -Math.sin(a) * d * 0.4);
        const dir = p1.clone().sub(p0).setY(0).normalize();
        return { at: glide(p0, p1, p0.clone().addScaledVector(dir, 3).setY(0.2), p1.clone().addScaledVector(dir, 3).setY(0.25)), dur: len * 0.9 };
      }],
      ['lantern', lanterns.length ? 1 + night * 4 : 0, () => {
        const o = pick(lanterns);
        return { at: orbit(V(o.x, 0, o.z), rand(1.3, 1.7), rand(0.8, 1.2), rand(0, 6.3), rand(0.5, 0.8), 0.6 * (o.s || 1)), dur: len * 0.9 };
      }],
      ['animal', animals.length ? 2.5 : 0, () => {
        // circle an animal, following it (smoothly) as it moves; further out for bigger ones
        const a = pick(animals), sz = Math.max(0, a.d.radius - 0.2);
        const c = V(a.x, Math.max(0, a.y), a.z), r = rand(1.3, 1.7) + sz * 4, h = rand(0.65, 0.95) + sz * 1.7;
        const a0 = rand(0, 6.3), sweep = rand(0.4, 0.7) * (Math.random() < 0.5 ? -1 : 1);
        return {
          at: (k) => {
            c.x += (a.x - c.x) * 0.03; c.y += (Math.max(0, a.y) - c.y) * 0.03; c.z += (a.z - c.z) * 0.03;
            const ang = a0 + sweep * k;
            return { pos: V(c.x + Math.sin(ang) * r, h + c.y * 0.8, c.z + Math.cos(ang) * r), target: V(c.x, c.y + 0.2 + sz * 1.1, c.z) };
          },
          dur: len * 0.9,
        };
      }],
      ['detail', features.length ? 1.5 : 0, () => {
        const o = pick(features);
        const h = (CATALOG[o.type].h || 0.5) * (o.s || 1);
        return { at: orbit(V(o.x, 0, o.z), rand(1.6, 2.2) + footprint(o) / (o.s || 1), Math.max(0.9, h * 0.8), rand(0, 6.3), rand(0.5, 0.8), Math.min(h * 0.6, 1.2)), dur: len * 0.9 };
      }],
    ].filter(([k, w]) => w > 0 && k !== this.lastKind);

    const total = kinds.reduce((a, [, w]) => a + w, 0);
    for (let attempt = 0; attempt < 30; attempt++) {
      let r = Math.random() * total, chosen = kinds[0];
      for (const k of kinds) { r -= k[1]; if (r <= 0) { chosen = k; break; } }
      const shot = chosen[2]();
      if (this.valid(shot)) { this.lastKind = chosen[0]; return { ...shot, kind: chosen[0] }; }
    }
    this.lastKind = 'wide';
    return { at: orbit(V(0.4, 0, 0.4), 10, 6, 0, 0.4, 0.3), dur: len * 1.25, kind: 'wide' };
  }

  /** Reject shots whose path passes through walls, the tree or objects. */
  valid(shot) {
    const s = this.app.store.s;
    const span = 1 + this.blend / shot.dur;
    for (let i = 0; i <= 16; i++) {
      const { pos: p } = shot.at((i / 16) * span);
      const inside = Math.abs(p.x) < HALF + 0.5 && Math.abs(p.z) < HALF + 0.5;
      if (!inside) { if (p.y < 2.2) return false; continue; }
      if (Math.abs(p.x) > HALF - 0.4 || Math.abs(p.z) > HALF - 0.4) { if (p.y < 1.6) return false; }
      if (p.y < 0.5) return false;
      const t = s.tree;
      if (Math.hypot(p.x - t.x, p.z - t.z) < 0.9 && p.y < 0.6 + t.height * 1.5) return false;
      for (const o of s.objects) {
        const c = CATALOG[o.type];
        if (!c) continue;
        const sc = o.s || 1;
        if (Math.hypot(p.x - o.x, p.z - o.z) < footprint(o) + 0.3 && p.y < (c.h || 0.5) * sc + 0.3) return false;
      }
    }
    return true;
  }
}
