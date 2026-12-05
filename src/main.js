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
import { PRESETS, detectPreset } from './gfx.js';
import { HALF, POND } from './layout.js';

const canvas = document.getElementById('c');
// MSAA can only be chosen when the WebGL context is created, so read the saved setting first.
const startAA = loadLocal()?.settings?.gfx?.aa ?? PRESETS[detectPreset()].aa;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: startAA, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false; // re-rendered only when something that casts shadows changes
const fpsEl = document.getElementById('fps');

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
  aaAtStart: startAA, gfx: null, dynScale: 1, shadowDirty: true,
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
  /** Apply graphics settings (see gfx.js): resolution, shadows, lantern lights, particles, frame cap. */
  applyGraphics(g) {
    app.gfx = g;
    if (g.scale !== 'auto') app.dynScale = g.scale;
    else if (app._lastScale !== 'auto') app.dynScale = 1;
    app._lastScale = g.scale;
    app.applyPixelRatio();
    const on = g.shadows !== 'off';
    const type = g.shadows === 'soft' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    if (renderer.shadowMap.enabled !== on || renderer.shadowMap.type !== type) {
      renderer.shadowMap.enabled = on;
      renderer.shadowMap.type = type;
      sky.sun.castShadow = on;
      scene.traverse((o) => { if (o.material) [].concat(o.material).forEach((m) => { m.needsUpdate = true; }); });
    }
    sky.setShadowSize(g.shadows === 'soft' ? 2048 : 1024);
    objects.setLightCount(g.lights);
    app.maxLights = g.lights;
    weather.setQuality(g.particles);
    fpsEl.hidden = !g.showFps;
    app.shadowDirty = true;
  },
  applyPixelRatio() {
    const base = Math.min(window.devicePixelRatio || 1, app.gfx.cap);
    renderer.setPixelRatio(Math.max(0.35, base * app.dynScale));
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
    const key = JSON.stringify(s.settings.gfx);
    if (app._gfxKey !== key) { app._gfxKey = key; app.applyGraphics(s.settings.gfx); }
    audio.setVolume(s.settings.volume);
  }
  if (has('tree') || has('objects') || has('season')) app.shadowDirty = true;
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
    if (env.shadowMoved || app.shadowDirty) { renderer.shadowMap.needsUpdate = true; app.shadowDirty = false; }
  }
  if (!director.active) controls.update();
  renderer.render(scene, camera);
  pip.capture(false, dt);
}
app.tick = step;

// Frame-rate cap: skip animation frames until the interval has passed (keeps the average rate exact).
let nextFrame = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const cap = app.gfx?.fps || 0;
  if (cap) {
    const interval = 1000 / cap;
    if (now < nextFrame - 1.5) return;
    nextFrame = Math.max(nextFrame + interval, now);
  }
  step();
  monitor(now);
}

// Dynamic resolution: measure FPS each second; lower the render scale when frames are slow,
// raise it again when there is headroom (but don't immediately retry a level that was too slow).
const perf = { frames: 0, t0: 0, fps: 0, low: 0, high: 0, ceiling: 1, ceilingUntil: 0, settleUntil: 0 };
app.perf = perf;
function monitor(now) {
  perf.frames++;
  if (!perf.t0) { perf.t0 = now; perf.settleUntil = now + 3000; }
  const el = now - perf.t0;
  if (el < 1000) return;
  perf.fps = (perf.frames * 1000) / el;
  perf.frames = 0; perf.t0 = now;
  const g = app.gfx;
  if (!g) return;
  if (g.showFps) fpsEl.textContent = `${Math.round(perf.fps)} fps · ${Math.round(renderer.getPixelRatio() * 100)}% res`;
  if (g.scale !== 'auto' || now < perf.settleUntil) return;
  const target = (g.fps || 60) * 0.88;
  if (perf.fps < target) { perf.low++; perf.high = 0; } else { perf.high++; perf.low = 0; }
  if (perf.low >= 2 && perf.dropFps && perf.fps < perf.dropFps * 1.08) {
    // The last step down didn't help, so the limit isn't the GPU (e.g. browser battery saver or
    // a 50 Hz screen capping frames). Go back up and leave the resolution alone for a while.
    app.dynScale = perf.dropFrom;
    perf.dropFps = 0; perf.low = 0;
    perf.settleUntil = now + 60000;
    app.applyPixelRatio();
  } else if (perf.low >= 2 && app.dynScale > 0.5) {
    perf.dropFps = perf.fps; perf.dropFrom = app.dynScale;
    perf.ceiling = app.dynScale;          // this level was too slow
    perf.ceilingUntil = now + 30000;      // don't go back to it for a while
    app.dynScale = Math.max(0.5, +(app.dynScale - 0.1).toFixed(2));
    perf.low = 0;
    app.applyPixelRatio();
  } else if (perf.high >= 4 && app.dynScale < 1) {
    const next = Math.min(1, +(app.dynScale + 0.05).toFixed(2));
    if (now > perf.ceilingUntil || next < perf.ceiling) { app.dynScale = next; perf.dropFps = 0; app.applyPixelRatio(); }
    perf.high = 0;
  }
}
document.addEventListener('visibilitychange', () => { perf.t0 = 0; perf.frames = 0; });

window.addEventListener('pagehide', () => store.s && saveNow(store.s));
document.addEventListener('visibilitychange', () => { if (document.hidden && store.s) saveNow(store.s); });

resize();
boot().then(() => requestAnimationFrame(frame));

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e)));
}
