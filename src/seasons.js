import * as THREE from 'three';
import { HALF } from './layout.js';
import { globalUniforms, smoothstep } from './util.js';

const PALETTES = {
  petals: ['#f6c3d2', '#f9dbe4', '#f2a9bf', '#ffffff'],
  leaves: ['#d0532c', '#e08a2e', '#c23a26', '#e3b23c'],
  snow: ['#ffffff'],
  fireflies: ['#ffe68a', '#fff3b0'],
};

/** A CPU-animated point cloud with per-point colour, size, phase and optional blinking. */
class Cloud {
  constructor(scene, count, { additive = false, blink = false, size = 1, shape = 0 } = {}) {
    this.count = count;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    const col = new Float32Array(count * 3), ph = new Float32Array(count), sz = new Float32Array(count);
    for (let i = 0; i < count; i++) { ph[i] = Math.random(); sz[i] = (0.6 + Math.random() * 0.8) * size; }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    this.geo.setAttribute('aPhase', new THREE.BufferAttribute(ph, 1));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(sz, 1));
    this.col = col; this.ph = ph;
    this.uniforms = { uTime: globalUniforms.uTime, uOpacity: { value: 0 }, uScale: { value: 300 }, uBlink: { value: blink ? 1 : 0 }, uShape: { value: shape }, uLight: { value: 1 } };
    this.mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, // uLight dims unlit particles at night
 depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: `attribute vec3 aColor; attribute float aPhase; attribute float aSize;
        uniform float uScale, uTime, uBlink; varying vec3 vColor; varying float vAlpha; varying float vRot;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = aSize * uScale / -mv.z;
          vColor = aColor;
          float b = 0.5 + 0.5 * sin(uTime * 2.3 + aPhase * 40.0);
          vAlpha = mix(1.0, b * b, uBlink);
          vRot = uTime * (0.6 + aPhase) + aPhase * 6.28;
        }`,
      fragmentShader: `uniform float uOpacity, uShape, uLight; varying vec3 vColor; varying float vAlpha; varying float vRot;
        void main(){
          vec2 p = gl_PointCoord - 0.5;
          float c = cos(vRot), s = sin(vRot);
          p = mat2(c, -s, s, c) * p;
          if (uShape > 0.5) p.y *= 2.0;                 // petal / leaf: squashed ellipse
          float d = length(p);
          float a = smoothstep(0.5, 0.2, d) * vAlpha * uOpacity;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vColor * uLight, a);
          #include <colorspace_fragment>
        }`,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
    scene.add(this.points);
    this.opacity = 0;
  }
  setPalette(list) {
    const c = new THREE.Color();
    for (let i = 0; i < this.count; i++) {
      c.set(list[i % list.length]).convertSRGBToLinear();
      this.col[i * 3] = c.r; this.col[i * 3 + 1] = c.g; this.col[i * 3 + 2] = c.b;
    }
    this.geo.attributes.aColor.needsUpdate = true;
  }
  fade(target, dt, speed = 0.6) {
    this.opacity += (target - this.opacity) * Math.min(1, dt * speed);
    this.uniforms.uOpacity.value = this.opacity;
    this.points.visible = this.opacity > 0.01;
    return this.points.visible;
  }
}

const rand = (a, b) => a + Math.random() * (b - a);

export class Weather {
  constructor(scene) {
    this.scene = scene;
    this.fallers = new Cloud(scene, 260, { size: 0.09, shape: 1 });
    this.fallers.setPalette(PALETTES.petals);
    this.snow = new Cloud(scene, 900, { size: 0.06 });
    this.snow.setPalette(PALETTES.snow);
    this.flies = new Cloud(scene, 70, { size: 0.12, additive: true, blink: true });
    this.flies.setPalette(PALETTES.fireflies);
    for (const c of [this.fallers, this.snow]) for (let i = 0; i < c.count; i++) this.respawn(c, i, true);
    for (let i = 0; i < this.flies.count; i++) this.respawnFly(i);

    // Rain: short line segments
    this.rainCount = 900;
    this.rainPos = new Float32Array(this.rainCount * 6);
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rainMat = new THREE.LineBasicMaterial({ color: '#b8c6d4', transparent: true, opacity: 0, depthWrite: false });
    this.rain = new THREE.LineSegments(rg, this.rainMat);
    this.rain.frustumCulled = false;
    for (let i = 0; i < this.rainCount; i++) this.respawnRain(i, true);
    scene.add(this.rain);

    this.season = 'spring';
    this.snowCover = 0;
    this.quality = 1;
  }

  setSeason(season) {
    if (season === this.season) return;
    this.season = season;
    if (season === 'autumn') this.fallers.setPalette(PALETTES.leaves);
    if (season === 'spring') this.fallers.setPalette(PALETTES.petals);
  }

  /** q = fraction of particles drawn (1 = all). */
  setQuality(q) {
    this.quality = q;
    this.fallers.geo.setDrawRange(0, Math.round(this.fallers.count * q));
    this.snow.geo.setDrawRange(0, Math.round(this.snow.count * q));
    this.flies.geo.setDrawRange(0, Math.round(this.flies.count * Math.max(0.5, q)));
    this.rain.geometry.setDrawRange(0, Math.round(this.rainCount * q) * 2);
  }

  respawn(c, i, initial) {
    const p = c.pos, v = c.vel, k = i * 3;
    p[k] = rand(-HALF - 2, HALF + 2); p[k + 1] = initial ? rand(0, 6) : rand(5, 7); p[k + 2] = rand(-HALF - 2, HALF + 2);
    v[k] = rand(-0.1, 0.1); v[k + 1] = 0; v[k + 2] = rand(-0.1, 0.1);
  }
  respawnFly(i) {
    const p = this.flies.pos, k = i * 3;
    p[k] = rand(-HALF + 0.5, HALF - 0.5); p[k + 1] = rand(0.2, 1.6); p[k + 2] = rand(-HALF + 0.5, HALF - 0.5);
  }
  respawnRain(i, initial) {
    const p = this.rainPos, k = i * 6;
    const x = rand(-HALF - 3, HALF + 3), z = rand(-HALF - 3, HALF + 3), y = initial ? rand(0, 9) : rand(8, 10);
    p[k] = x; p[k + 1] = y; p[k + 2] = z; p[k + 3] = x + 0.02; p[k + 4] = y + 0.28; p[k + 5] = z + 0.02;
  }

  /** Returns the target snow cover so materials can follow. */
  update(dt, t, env, s) {
    const ambience = s.ambience;
    const season = s.season, weather = s.weather;
    const night = env.night;
    this.fallers.uniforms.uLight.value = this.snow.uniforms.uLight.value = 1 - night * 0.72 - env.rain * 0.3;

    // Petals / leaves
    const fallTarget = ambience && (season === 'spring' || season === 'autumn') && weather !== 'snow' ? (weather === 'rain' ? 0.3 : 1) : 0;
    if (this.fallers.fade(fallTarget, dt)) {
      const c = this.fallers, p = c.pos, v = c.vel;
      const fallSpeed = season === 'autumn' ? 0.42 : 0.26;
      for (let i = 0; i < c.count; i++) {
        const k = i * 3, ph = c.ph[i] * 20;
        p[k] += (v[k] + Math.sin(t * 0.9 + ph) * 0.25 + 0.12) * dt;
        p[k + 1] -= fallSpeed * (0.7 + c.ph[i] * 0.6) * dt;
        p[k + 2] += (v[k + 2] + Math.cos(t * 0.7 + ph) * 0.2) * dt;
        if (p[k + 1] < 0.01) this.respawn(c, i, false);
      }
      c.geo.attributes.position.needsUpdate = true;
    }

    // Snow
    if (this.snow.fade(weather === 'snow' ? 1 : 0, dt)) {
      const c = this.snow, p = c.pos;
      for (let i = 0; i < c.count; i++) {
        const k = i * 3, ph = c.ph[i] * 30;
        p[k] += Math.sin(t * 0.6 + ph) * 0.15 * dt;
        p[k + 1] -= (0.45 + c.ph[i] * 0.4) * dt;
        p[k + 2] += Math.cos(t * 0.5 + ph) * 0.15 * dt;
        if (p[k + 1] < 0) this.respawn(c, i, false);
      }
      c.geo.attributes.position.needsUpdate = true;
    }

    // Fireflies on warm nights
    const flyTarget = ambience && season !== 'winter' && weather === 'clear' ? smoothstep(0.3, 0.8, night) * (season === 'summer' ? 1 : 0.6) : 0;
    if (this.flies.fade(flyTarget, dt, 0.4)) {
      const c = this.flies, p = c.pos;
      for (let i = 0; i < c.count; i++) {
        const k = i * 3, ph = c.ph[i] * 50;
        p[k] += Math.sin(t * 0.4 + ph) * 0.18 * dt;
        p[k + 1] += Math.sin(t * 0.6 + ph * 1.3) * 0.08 * dt;
        p[k + 2] += Math.cos(t * 0.35 + ph * 0.7) * 0.18 * dt;
        if (Math.abs(p[k]) > HALF || Math.abs(p[k + 2]) > HALF || p[k + 1] < 0.1 || p[k + 1] > 2) this.respawnFly(i);
      }
      c.geo.attributes.position.needsUpdate = true;
    }

    // Rain
    const rainTarget = weather === 'rain' ? 0.45 : 0;
    this.rainMat.opacity += (rainTarget - this.rainMat.opacity) * Math.min(1, dt * 0.8);
    this.rain.visible = this.rainMat.opacity > 0.01;
    if (this.rain.visible) {
      const p = this.rainPos;
      for (let i = 0; i < this.rainCount; i++) {
        const k = i * 6;
        p[k + 1] -= 9 * dt; p[k + 4] -= 9 * dt;
        p[k] += 0.4 * dt; p[k + 3] += 0.4 * dt;
        if (p[k + 1] < 0) this.respawnRain(i, false);
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
    }

    // Snow cover on surfaces
    const coverTarget = weather === 'snow' ? 1 : weather === 'rain' ? 0 : season === 'winter' ? 0.6 : 0;
    const rate = coverTarget > this.snowCover ? 0.05 : 0.12;
    this.snowCover += Math.sign(coverTarget - this.snowCover) * Math.min(Math.abs(coverTarget - this.snowCover), rate * dt);
    globalUniforms.uSnow.value = this.snowCover;
  }

  /** Jump snow cover straight to its target (after loading a garden). */
  settle(s) {
    this.snowCover = s.weather === 'snow' ? 1 : s.weather === 'rain' ? 0 : s.season === 'winter' ? 0.6 : 0;
    globalUniforms.uSnow.value = this.snowCover;
  }
}
