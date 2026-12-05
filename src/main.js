import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { store } from './state.js';
import { defaultState } from './defaults.js';
import { loadLocal, saveSoon, saveNow, decodeShare } from './storage.js';
import { Courtyard } from './courtyard.js';
import { Gravel } from './gravel.js';
import { Sky } from './sky.js';
import { Bonsai } from './bonsai.js';
import { Water } from './water.js';
import { Koi } from './koi.js';
import { Objects } from './objects.js';
import { Weather } from './seasons.js';
import { Ambience } from './audio.js';
import { setupInput } from './input.js';
import { setupUI } from './ui.js';
import { Director } from './director.js';
import { PiP } from './pip.js';
import { globalUniforms, clamp } from './util.js';
import { HALF, POND } from './layout.js';

const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 300);
const wide = () => window.innerWidth > 720;
const HOME = { pos: new THREE.Vector3(1.9, 7.6, 12.6), target: new THREE.Vector3(1.2, 0.3, 0.6) };
if (!wide()) { HOME.pos.set(0.3, 13.5, 15.5); HOME.target.set(0, 0, 2.2); }
camera.position.copy(HOME.pos);

const controls = new OrbitControls(camera, canvas);
controls.target.copy(HOME.target);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 1.6;
controls.maxDistance = 24;
controls.maxPolarAngle = 1.38;
controls.minPolarAngle = 0.15;
controls.addEventListener('change', () => {
  const t = controls.target;
  t.x = clamp(t.x, -HALF, HALF); t.z = clamp(t.z, -HALF, HALF + 1); t.y = clamp(t.y, 0, 2.5);
});

// ---------- world ----------
const courtyard = new Courtyard(scene);
const gravel = new Gravel(scene, renderer);
const sky = new Sky(scene, renderer);
const bonsai = new Bonsai(scene);
const water = new Water(scene);
const koi = new Koi(scene);
const objects = new Objects(scene);
const weather = new Weather(scene);
const audio = new Ambience();

const app = {
  THREE, renderer, scene, camera, controls, canvas, courtyard, gravel, sky, bonsai, water, koi, objects, weather, audio,
  store, mode: 'view', HOME, env: null, maxLights: 4, layout: { POND },
  toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 2200);
  },
  /** Smoothly move the camera to a target/position. */
  flyTo(target, pos, dur = 0.9) {
    const t0 = performance.now(), a = controls.target.clone(), b = camera.position.clone();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / (dur * 1000));
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      controls.target.lerpVectors(a, target, e);
      camera.position.lerpVectors(b, pos, e);
      if (k < 1) requestAnimationFrame(step);
    };
    step();
  },
  focusTree() {
    const t = store.s.tree;
    const target = new THREE.Vector3(t.x, 0.95 + t.height * 0.35, t.z);
    const dir = camera.position.clone().sub(controls.target).setY(0).normalize();
    if (dir.lengthSq() < 0.1) dir.set(0, 0, 1);
    const pos = target.clone().add(dir.multiplyScalar(3.2)).add(new THREE.Vector3(0, 1.1, 0));
    this.flyTo(target, pos);
  },
  home() { this.flyTo(HOME.target.clone(), HOME.pos.clone()); },
  applyQuality(q) {
    const high = q === 'high';
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, high ? 2 : 1.25));
    sky.setShadowSize(high ? 2048 : 1024);
    weather.setQuality(high ? 1 : 0);
    app.maxLights = high ? 4 : 2;
    resize();
  },
};
app.director = new Director(app);
app.pip = new PiP(app);
const { director, pip } = app;
window.__zen = app; // handy for debugging

// ---------- state wiring ----------
store.subscribe((sections, source) => {
  const s = store.s;
  const has = (k) => sections.includes(k);
  if (has('strokes')) gravel.apply(s.strokes);
  if (has('tree')) bonsai.build(s.tree);
  if (has('objects')) objects.apply(s.objects);
  if (has('water')) { water.apply(s.water); koi.apply(s.water); }
  if (has('season')) {
    bonsai.setSeason(s.season); objects.setSeason(s.season); courtyard.setSeason(s.season); weather.setSeason(s.season);
  }
  if (has('settings')) {
    if (app._quality !== s.settings.quality) { app._quality = s.settings.quality; app.applyQuality(s.settings.quality); }
    audio.setVolume(s.settings.volume);
  }
  if (source === 'load') weather.settle(s);
  if (!sections.every((k) => k === 'history')) saveSoon(s);
});

async function boot() {
  let initial = loadLocal();
  const m = location.hash.match(/#g=([\w-]+)/);
  if (m) {
    try {
      const shared = await decodeShare(m[1]);
      if (!initial || confirm('Open the shared garden? It will replace the garden saved on this device.')) {
        shared.settings = initial ? initial.settings : shared.settings;
        initial = shared;
      }
    } catch (e) { console.warn('bad share link', e); }
    history.replaceState(null, '', location.pathname + location.search);
  }
  const firstRun = !initial;
  store.init(initial || defaultState());
  setupInput(app);
  setupUI(app);
  if (firstRun && !localStorage.getItem('zen-hint-seen')) document.getElementById('hint').hidden = false;
}

// ---------- loop ----------
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // portrait phones: pull back so the garden fits
  camera.fov = w / h < 0.8 ? 55 : 40;
  camera.updateProjectionMatrix();
  const scale = (h * renderer.getPixelRatio()) / (2 * Math.tan((camera.fov * Math.PI) / 360));
  for (const c of [weather.fallers, weather.snow, weather.flies]) c.uniforms.uScale.value = scale;
}
window.addEventListener('resize', resize);

const clock = new THREE.Clock();
let saveTimer = 0, simTime = 0;
/** One simulation + render step. Driven by requestAnimationFrame, or by the PiP worker while hidden. */
function step() {
  const dt = app.paused ? 0 : Math.min(clock.getDelta(), 0.05);
  if (app.paused) clock.getDelta();
  simTime += dt;
  const t = simTime;
  const s = store.s;
  if (s) {
    globalUniforms.uTime.value = t;
    if (s.sky.auto) {
      s.sky.hour = (s.sky.hour + dt * s.sky.speed * 0.1) % 24; // 1x = a full day in 4 minutes
      saveTimer += dt;
      if (saveTimer > 10) { saveTimer = 0; saveSoon(s); }
      app.onHourTick?.();
    }
    const env = sky.update(dt, s.sky.hour, s.weather, camera);
    app.env = env;
    water.update(dt, env);
    koi.update(dt, t, water);
    objects.update(dt, t, env, app.maxLights);
    weather.update(dt, t, env, s);
    gravel.update();
    audio.update(dt, { night: env.night, rain: env.rain, wind: s.weather === 'rain' ? 0.8 : 0.45, flow: s.water.flow });
    director.update(dt);
    if (s.settings.theme === 'garden') app.applyTheme?.();
  }
  if (!director.active) controls.update();
  renderer.render(scene, camera);
  pip.capture(false, dt);
}
app.tick = step;
function frame() {
  step();
  requestAnimationFrame(frame);
}

window.addEventListener('pagehide', () => store.s && saveNow(store.s));
document.addEventListener('visibilitychange', () => { if (document.hidden && store.s) saveNow(store.s); });

resize();
boot().then(() => requestAnimationFrame(frame));

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e)));
}
