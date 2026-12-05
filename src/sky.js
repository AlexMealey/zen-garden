import * as THREE from 'three';
import { clamp, lerp, smoothstep, mulberry32 } from './util.js';

// Time-of-day keyframes (colours are sRGB hex)
const KEYS = [
  { h: 0,    top: '#0b1330', hor: '#1c2848', bot: '#121a30', fog: '#1a2440', light: '#a8bce8', li: 0.95, hs: '#4a5d8e', hg: '#262b38', hi: 0.8,  exp: 1.05, stars: 1 },
  { h: 4.8,  top: '#1d2547', hor: '#4a4f72', bot: '#262a44', fog: '#3d4466', light: '#a8b8de', li: 0.7,  hs: '#56608a', hg: '#2e2e3a', hi: 0.7,  exp: 0.95, stars: 0.7 },
  { h: 6.4,  top: '#6680b0', hor: '#f4b48a', bot: '#a08a80', fog: '#e8b89c', light: '#ffc290', li: 1.6,  hs: '#a8b8d8', hg: '#6a5a4a', hi: 0.7,  exp: 1.0,  stars: 0 },
  { h: 9,    top: '#6fa2d8', hor: '#d2e4ef', bot: '#b8c4c8', fog: '#d6e3ea', light: '#fff1dc', li: 2.6,  hs: '#c0d6ee', hg: '#857a68', hi: 1.0,  exp: 1.0,  stars: 0 },
  { h: 13,   top: '#5c97d6', hor: '#dae9f2', bot: '#bcc8cc', fog: '#dde8ee', light: '#ffffff', li: 2.9,  hs: '#c4dcf2', hg: '#8a8070', hi: 1.05, exp: 1.0,  stars: 0 },
  { h: 16.5, top: '#6a8fc4', hor: '#f2dcb8', bot: '#c0b8a8', fog: '#ecdcc0', light: '#ffe2b4', li: 2.4,  hs: '#c8cfe0', hg: '#8a7560', hi: 0.95, exp: 1.0,  stars: 0 },
  { h: 18.8, top: '#4a5a92', hor: '#f49a68', bot: '#8a6a68', fog: '#dc9272', light: '#ff9c5c', li: 1.4,  hs: '#9a90b8', hg: '#5a4540', hi: 0.65, exp: 1.0,  stars: 0 },
  { h: 20.3, top: '#1c2450', hor: '#5a4a78', bot: '#2a2440', fog: '#3c3a5c', light: '#a8b0e4', li: 0.8, hs: '#56588a', hg: '#2e2a36', hi: 0.75,  exp: 0.95, stars: 0.6 },
  { h: 24,   top: '#0b1330', hor: '#1c2848', bot: '#121a30', fog: '#1a2440', light: '#a8bce8', li: 0.95, hs: '#4a5d8e', hg: '#262b38', hi: 0.8,  exp: 1.05, stars: 1 },
];
const COLOR_KEYS = ['top', 'hor', 'bot', 'fog', 'light', 'hs', 'hg'];
const NUM_KEYS = ['li', 'hi', 'exp', 'stars'];
const RAIN_GREY = new THREE.Color('#7f8892');
const _grey = new THREE.Color();
// Parse the keyframe colours once; sample() writes into one reused object (no per-frame garbage).
const PARSED = KEYS.map((k) => Object.fromEntries(COLOR_KEYS.map((c) => [c, new THREE.Color(k[c])])));
const OUT = Object.fromEntries(COLOR_KEYS.map((c) => [c, new THREE.Color()]));

function sample(h) {
  let i = 0;
  while (i < KEYS.length - 2 && KEYS[i + 1].h <= h) i++;
  const a = KEYS[i], b = KEYS[i + 1];
  const t = smoothstep(0, 1, (h - a.h) / (b.h - a.h));
  for (const k of COLOR_KEYS) OUT[k].lerpColors(PARSED[i][k], PARSED[i + 1][k], t);
  for (const k of NUM_KEYS) OUT[k] = lerp(a[k], b[k], t);
  return OUT;
}
const _sunDir = new THREE.Vector3(), _moonDir = new THREE.Vector3();

export class Sky {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    scene.fog = new THREE.Fog('#dde8ee', 22, 75);

    this.uniforms = {
      top: { value: new THREE.Color() }, hor: { value: new THREE.Color() }, bot: { value: new THREE.Color() },
      sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunColor: { value: new THREE.Color() }, sunVis: { value: 1 },
    };
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(90, 32, 16), new THREE.ShaderMaterial({
      uniforms: this.uniforms, side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false,
      vertexShader: `varying vec3 vDir;
        void main(){ vDir = normalize(position); vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }`,
      fragmentShader: `varying vec3 vDir; uniform vec3 top, hor, bot, sunDir, sunColor; uniform float sunVis;
        void main(){
          vec3 d = normalize(vDir); float h = d.y;
          vec3 col = h > 0.0 ? mix(hor, top, pow(smoothstep(0.0, 1.0, h), 0.55)) : mix(hor, bot, smoothstep(0.0, -0.25, h));
          float s = max(dot(d, sunDir), 0.0);
          col += sunColor * (pow(s, 900.0) * 3.0 + pow(s, 24.0) * 0.22 + pow(s, 4.0) * 0.06) * sunVis;
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
    }));
    this.dome.renderOrder = -10;
    this.dome.frustumCulled = false;
    scene.add(this.dome);

    // Stars
    const rng = mulberry32(5);
    const sp = [];
    for (let i = 0; i < 700; i++) {
      const u = rng() * Math.PI * 2, v = Math.acos(rng() * 0.95);
      sp.push(Math.sin(v) * Math.cos(u) * 80, Math.cos(v) * 80, Math.sin(v) * Math.sin(u) * 80);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    this.starMat = new THREE.PointsMaterial({ color: '#ffffff', size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false });
    this.stars = new THREE.Points(sg, this.starMat);
    this.stars.renderOrder = -9;
    scene.add(this.stars);

    // Moon
    this.moon = new THREE.Mesh(new THREE.IcosahedronGeometry(2.4, 1), new THREE.MeshBasicMaterial({ color: '#f4efdc', fog: false, transparent: true }));
    scene.add(this.moon);

    // Lights
    this.sun = new THREE.DirectionalLight('#ffffff', 2.5);
    this.sun.castShadow = true;
    const sc = this.sun.shadow.camera;
    sc.left = -8; sc.right = 8; sc.top = 8; sc.bottom = -8; sc.near = 1; sc.far = 45;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.025;
    this.sun.shadow.radius = 3;
    scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight('#c4dcf2', '#8a8070', 0.9);
    scene.add(this.hemi);

    this.env = { hour: 12, night: 0, rain: 0, light: new THREE.Color(), sunDir: new THREE.Vector3(), water: new THREE.Color() };
    this.rainAmt = 0;
    this.snowAmt = 0;
  }

  setShadowSize(n) {
    if (this.sun.shadow.mapSize.x === n) return;
    this.sun.shadow.mapSize.set(n, n);
    if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
  }

  update(dt, hour, weather, camera) {
    const k = sample(((hour % 24) + 24) % 24);
    this.rainAmt += ((weather === 'rain' ? 1 : weather === 'snow' ? 0.45 : 0) - this.rainAmt) * Math.min(1, dt * 0.8);
    const r = this.rainAmt;
    if (r > 0.001) {
      _grey.copy(RAIN_GREY).multiplyScalar(0.25 + 0.75 * Math.max(0.15, (k.li / 2.9)));
      for (const c of ['top', 'hor', 'bot', 'fog']) k[c].lerp(_grey, r * 0.65);
    }

    // Sun path: rises in the east (-x) at 6, sets west (+x) at 18, slightly to the south (+z, toward camera)
    const a = ((hour - 6) / 12) * Math.PI;
    const sunDir = _sunDir.set(-Math.cos(a), Math.sin(a), 0.55).normalize();
    const moonA = a + Math.PI;
    const moonDir = _moonDir.set(-Math.cos(moonA) * 0.8, Math.max(0.35, Math.sin(moonA)), -0.45).normalize();
    const sunUp = sunDir.y > 0.0;
    const dir = sunUp ? sunDir : moonDir;
    const fade = sunUp ? smoothstep(0.0, 0.12, sunDir.y) : smoothstep(0.0, 0.12, -sunDir.y);

    this.uniforms.top.value.copy(k.top);
    this.uniforms.hor.value.copy(k.hor);
    this.uniforms.bot.value.copy(k.bot);
    this.uniforms.sunDir.value.copy(sunDir);
    this.uniforms.sunColor.value.copy(k.light);
    this.uniforms.sunVis.value = smoothstep(-0.05, 0.05, sunDir.y) * (1 - r * 0.9);

    this.sun.color.copy(k.light);
    this.sun.intensity = k.li * fade * (1 - r * 0.6);
    this.sun.position.copy(dir).multiplyScalar(20);
    this.sun.target.position.set(0, 0, 0);
    this.hemi.color.copy(k.hs);
    this.hemi.groundColor.copy(k.hg);
    this.hemi.intensity = k.hi * (1 + r * 0.25);
    this.scene.fog.color.copy(k.fog);
    this.scene.fog.near = lerp(22, 9, r);
    this.scene.fog.far = lerp(75, 40, r);
    this.renderer.toneMappingExposure = k.exp;

    const night = clamp(1 - smoothstep(5.2, 7.0, hour) + smoothstep(18.6, 20.2, hour), 0, 1);
    this.starMat.opacity = k.stars * (1 - r);
    this.moon.material.opacity = night * (1 - r * 0.8);
    this.moon.visible = night > 0.01;
    this.moon.position.copy(moonDir).multiplyScalar(75).add(camera.position);
    this.dome.position.copy(camera.position);
    this.stars.position.copy(camera.position);

    const env = this.env;
    env.hour = hour; env.night = night; env.rain = weather === 'rain' ? r : 0;
    env.light.copy(k.light);
    // The shadow map only needs re-rendering when the light has visibly moved.
    env.shadowMoved = env.sunDir.angleTo(dir) > 0.004;
    if (env.shadowMoved) env.sunDir.copy(dir);
    env.hor = k.hor; env.top = k.top;
    return env;
  }
}
