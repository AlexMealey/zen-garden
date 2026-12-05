import * as THREE from 'three';
import { HALF } from './layout.js';
import { globalUniforms, smoothstep } from './util.js';

const PALETTES = {
  petals: ['#f6c3d2', '#f9dbe4', '#f2a9bf', '#ffffff'],
  leaves: ['#d0532c', '#e08a2e', '#c23a26', '#e3b23c'],
  snow: ['#ffffff'],
  fireflies: ['#ffe68a', '#fff3b0'],
};

// Particle motion runs entirely in the vertex shader: each point stores a random start position
// and phase, and its current position is a formula of time. The CPU only advances a few scalars
// (fall distance, drift) and the fade, so nothing is re-uploaded per frame.
const BOX_LO = [-HALF - 2, 0, -HALF - 2], BOX_SIZE = [2 * HALF + 4, 7, 2 * HALF + 4];
const FLY_LO = [-HALF + 0.5, 0.2, -HALF + 0.5], FLY_SIZE = [2 * HALF - 1, 1.4, 2 * HALF - 1];

const MOTION = {
  // petals / leaves: sway sideways while falling, drift with the breeze
  fall: `
    float ph = aPhase * 20.0;
    p.y -= uFall * (0.7 + aPhase * 0.6);
    p.x += uDrift + (aPhase - 0.5) * 0.2 * uFall + sin(uTime * 0.9 + ph) * 0.28;
    p.z += (fract(aPhase * 7.31) - 0.5) * 0.2 * uFall + sin(uTime * 0.7 + ph) * 0.28;
    p = uLo + mod(p - uLo, uSize);`,
  snow: `
    float ph = aPhase * 30.0;
    p.y -= uFall * (0.45 + aPhase * 0.4);
    p.x += sin(uTime * 0.6 + ph) * 0.25;
    p.z += sin(uTime * 0.5 + ph) * 0.3;
    p = uLo + mod(p - uLo, uSize);`,
  // fireflies wander around their home point
  fly: `
    float ph = aPhase * 50.0;
    p.x += sin(uTime * 0.4 + ph) * 0.45 + sin(uTime * 0.23 + ph * 2.0) * 0.25;
    p.y += sin(uTime * 0.6 + ph * 1.3) * 0.13;
    p.z += cos(uTime * 0.35 + ph * 0.7) * 0.45 + cos(uTime * 0.19 + ph * 3.0) * 0.25;`,
};

/** A GPU-animated point cloud with per-point colour, size, phase and optional blinking. */
class Cloud {
  constructor(scene, count, { additive = false, blink = false, size = 1, shape = 0, motion = 'fall', lo = BOX_LO, box = BOX_SIZE } = {}) {
    this.count = count;
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3), ph = new Float32Array(count), sz = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 3; k++) pos[i * 3 + k] = lo[k] + Math.random() * box[k];
      ph[i] = Math.random(); sz[i] = (0.6 + Math.random() * 0.8) * size;
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    this.geo.setAttribute('aPhase', new THREE.BufferAttribute(ph, 1));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(sz, 1));
    this.col = col;
    this.uniforms = {
      uTime: globalUniforms.uTime, uOpacity: { value: 0 }, uScale: { value: 300 }, uBlink: { value: blink ? 1 : 0 },
      uShape: { value: shape }, uLight: { value: 1 }, uFall: { value: 0 }, uDrift: { value: 0 },
      uLo: { value: new THREE.Vector3(...lo) }, uSize: { value: new THREE.Vector3(...box) },
    };
    this.mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, // uLight dims unlit particles at night
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: `attribute vec3 aColor; attribute float aPhase; attribute float aSize;
        uniform float uScale, uTime, uBlink, uFall, uDrift; uniform vec3 uLo, uSize;
        varying vec3 vColor; varying float vAlpha; varying float vRot;
        void main(){
          vec3 p = position;
          ${MOTION[motion]}
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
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

export class Weather {
  constructor(scene) {
    this.scene = scene;
    this.fallers = new Cloud(scene, 260, { size: 0.09, shape: 1, motion: 'fall' });
    this.fallers.setPalette(PALETTES.petals);
    this.snow = new Cloud(scene, 900, { size: 0.06, motion: 'snow' });
    this.snow.setPalette(PALETTES.snow);
    this.flies = new Cloud(scene, 70, { size: 0.12, additive: true, blink: true, motion: 'fly', lo: FLY_LO, box: FLY_SIZE });
    this.flies.setPalette(PALETTES.fireflies);

    // Rain: short slanted line segments, falling in the vertex shader. Each segment's two
    // vertices share a start point; aEnd picks the bottom (0) or top (1) end.
    this.rainCount = 900;
    const n = this.rainCount;
    const start = new Float32Array(n * 6), end = new Float32Array(n * 2);
    const lo = [-HALF - 3, 0, -HALF - 3], size = [2 * HALF + 6, 10, 2 * HALF + 6];
    for (let i = 0; i < n; i++) {
      const x = lo[0] + Math.random() * size[0], y = Math.random() * size[1], z = lo[2] + Math.random() * size[2];
      start.set([x, y, z, x, y, z], i * 6);
      end[i * 2 + 1] = 1;
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(start, 3));
    rg.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
    this.rainUniforms = {
      uFall: { value: 0 }, uOpacity: { value: 0 }, uColor: { value: new THREE.Color('#b8c6d4') },
      uLo: { value: new THREE.Vector3(...lo) }, uSize: { value: new THREE.Vector3(...size) },
    };
    this.rainMat = new THREE.ShaderMaterial({
      uniforms: this.rainUniforms, transparent: true, depthWrite: false,
      vertexShader: `attribute float aEnd; uniform float uFall; uniform vec3 uLo, uSize;
        void main(){
          vec3 p = position;
          float y = mod(p.y - uFall, uSize.y);
          p.x = uLo.x + mod(p.x - uLo.x + (uSize.y - y) * 0.044, uSize.x);   // slight wind slant
          p.y = y + aEnd * 0.28;
          p.x += aEnd * 0.02; p.z += aEnd * 0.02;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: `uniform vec3 uColor; uniform float uOpacity;
        void main(){ gl_FragColor = vec4(uColor, uOpacity);
          #include <colorspace_fragment>
        }`,
    });
    this.rain = new THREE.LineSegments(rg, this.rainMat);
    this.rain.frustumCulled = false;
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

  /** Returns the target snow cover so materials can follow. */
  update(dt, t, env, s) {
    const ambience = s.ambience;
    const season = s.season, weather = s.weather;
    const night = env.night;
    this.fallers.uniforms.uLight.value = this.snow.uniforms.uLight.value = 1 - night * 0.72 - env.rain * 0.3;

    // Petals / leaves (only scalars advance here; positions are computed in the shader)
    const fallTarget = ambience && (season === 'spring' || season === 'autumn') && weather !== 'snow' ? (weather === 'rain' ? 0.3 : 1) : 0;
    if (this.fallers.fade(fallTarget, dt)) {
      const u = this.fallers.uniforms;
      u.uFall.value = (u.uFall.value + (season === 'autumn' ? 0.42 : 0.26) * dt) % 7000;
      u.uDrift.value = (u.uDrift.value + 0.12 * dt) % 1400;
    }

    // Snow
    if (this.snow.fade(weather === 'snow' ? 1 : 0, dt)) {
      const u = this.snow.uniforms;
      u.uFall.value = (u.uFall.value + dt) % 7000;
    }

    // Fireflies on warm nights
    const flyTarget = ambience && season !== 'winter' && weather === 'clear' ? smoothstep(0.3, 0.8, night) * (season === 'summer' ? 1 : 0.6) : 0;
    this.flies.fade(flyTarget, dt, 0.4);

    // Rain
    const ru = this.rainUniforms;
    const rainTarget = weather === 'rain' ? 0.45 : 0;
    ru.uOpacity.value += (rainTarget - ru.uOpacity.value) * Math.min(1, dt * 0.8);
    this.rain.visible = ru.uOpacity.value > 0.01;
    if (this.rain.visible) ru.uFall.value = (ru.uFall.value + 9 * dt) % 10000;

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
