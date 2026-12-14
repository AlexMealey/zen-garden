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
import { Animals } from './animals.js';
import { Weather } from './seasons.js';
import { Ambience } from './audio.js';
import { setupInput } from './input.js';
import { setupUI } from './ui.js';
import { Director } from './director.js';
import { PiP } from './pip.js';
import { globalUniforms, clamp } from './util.js';
import { PRESETS, detectPreset } from './gfx.js';
import { makeTicker } from './ticker.js';
import { HALF } from './layout.js';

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
  app.needsRender = true; // keeps drawing while paused and the view moves (only fires after setup)
});

// ---------- keyboard camera: WASD move, Q/E turn, R/F up and down ----------
const FLY = { w: 1, a: 1, s: 1, d: 1, q: 1, e: 1, r: 1, f: 1 };
const held = new Set();
let flyFast = false; // Shift doubles the speed
const typing = (e) => e.target.closest?.('input, textarea, select, [contenteditable]');
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  flyFast = e.shiftKey;
  if (!FLY[k] || e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
  held.add(k);
  app.director?.stop();
  app.needsRender = true;
});
window.addEventListener('keyup', (e) => { flyFast = e.shiftKey; held.delete(e.key.toLowerCase()); });
window.addEventListener('blur', () => held.clear());
const flyStep = new THREE.Vector3(), flyFwd = new THREE.Vector3(), flyOff = new THREE.Vector3();
/** Moves camera and target together; called every frame with real (unpaused) time. */
function fly(dt) {
  if (!held.size) return;
  const t = controls.target, k = (key) => (held.has(key) ? 1 : 0);
  flyOff.copy(camera.position).sub(t);
  const dist = flyOff.length(), speed = (0.8 + dist * 0.22) * dt * (flyFast ? 2.5 : 1);
  const turn = k('e') - k('q');
  if (turn) { flyOff.applyAxisAngle(THREE.Object3D.DEFAULT_UP, -turn * 1.1 * dt); camera.position.copy(t).add(flyOff); }
  flyFwd.set(-flyOff.x, 0, -flyOff.z).normalize(); // forward along the ground
  const fwd = k('w') - k('s'), side = k('d') - k('a'), up = k('r') - k('f');
  flyStep.set(flyFwd.x * fwd - flyFwd.z * side, up, flyFwd.z * fwd + flyFwd.x * side);
  if (flyStep.lengthSq() > 0) {
    if (fwd && side) flyStep.x *= Math.SQRT1_2, flyStep.z *= Math.SQRT1_2;
    flyStep.multiplyScalar(speed);
    // clamp the target to the garden, then move the camera by however far the target really moved
    const ox = t.x, oy = t.y, oz = t.z;
    t.x = clamp(t.x + flyStep.x, -HALF, HALF); t.z = clamp(t.z + flyStep.z, -HALF, HALF + 1); t.y = clamp(t.y + flyStep.y, 0, 2.5);
    camera.position.x += t.x - ox; camera.position.y += t.y - oy; camera.position.z += t.z - oz;
    if (up && t.y === oy) camera.position.y = clamp(camera.position.y + flyStep.y, t.y + 0.4, t.y + 20); // past the target's range: raise or lower the eye
  }
  app.needsRender = true;
}

// ---------- world ----------
const courtyard = new Courtyard(scene);
const gravel = new Gravel(scene, renderer);
const sky = new Sky(scene, renderer);
const bonsai = new Bonsai(scene);
const water = new Water(scene);
water.camera = camera; // keeps edit handles a constant size on screen
const koi = new Koi(scene);
const objects = new Objects(scene);
const animals = new Animals(scene);
animals.onRipple = (x, z, strength) => water.addRipple(x, z, strength); // capybaras swimming
const weather = new Weather(scene);
const audio = new Ambience();

const app = {
  THREE, renderer, scene, camera, controls, canvas, courtyard, gravel, sky, bonsai, water, koi, objects, animals, weather, audio,
  store, mode: 'view', HOME, env: null, maxLights: 4,
  aaAtStart: startAA, gfx: null, dynScale: 1, shadowDirty: true,
  power: 'active', powerScale: 1, userPaused: false, needsRender: true,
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
      app.needsRender = true;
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
    renderer.setPixelRatio(Math.max(0.35, base * app.dynScale * app.powerScale));
    resize();
  },
  /** Manual pause: freezes every animation; the view is redrawn only when something changes. */
  setPaused(on) {
    app.userPaused = on;
    app.needsRender = true;
    perf.t0 = 0; perf.frames = 0;
    app.onPause?.(on);
  },
  togglePause() { app.setPaused(!app.userPaused); },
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
  if (has('animals')) animals.apply(s.animals, s);
  if (has('water')) { water.apply(s.water); koi.apply(s.water); gravel.setPonds(s.water.ponds); app.shadowDirty = true; }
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
  app.needsRender = true;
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
  // Picture in picture with the tab hidden: render straight at the stream size (16:9).
  const pipHidden = app.power === 'pip' && document.hidden;
  if (pipHidden) renderer.setPixelRatio(1);
  const w = pipHidden ? pip.streamSize.w : window.innerWidth, h = pipHidden ? pip.streamSize.h : window.innerHeight;
  renderer.setSize(w, h, false);
  app.needsRender = true;
  camera.aspect = w / h;
  // portrait phones: pull back so the garden fits
  camera.fov = w / h < 0.8 ? 55 : 40;
  camera.updateProjectionMatrix();
  const scale = (h * renderer.getPixelRatio()) / (2 * Math.tan((camera.fov * Math.PI) / 360));
  for (const c of [weather.fallers, weather.snow, weather.flies]) c.uniforms.uScale.value = scale;
}
window.addEventListener('resize', resize);
app.onPipResize = () => { if (app.power === 'pip' && document.hidden) resize(); };

const clock = new THREE.Clock();
let saveTimer = 0, simTime = 0;
/** One simulation + render step. Driven by requestAnimationFrame, or by the PiP worker while hidden. */
const audioEnv = (env, s) => ({ night: env?.night || 0, rain: env?.rain || 0, wind: s.weather === 'rain' ? 0.8 : 0.45, flow: s.water.streams.length ? s.water.flow : 0 });
let sunShadowAt = 0, sunShadowPending = false;
function step() {
  const raw = Math.min(clock.getDelta(), 0.05);
  // PiP's own pause button (app.paused) or the manual pause (app.userPaused) freeze the garden;
  // sound keeps its own clock so the ambience carries on.
  const dt = app.paused || app.userPaused ? 0 : raw;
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
    if (app.waterDirty) { // live pond/stream drags: rebuild at most once per frame
      app.waterDirty = false;
      water.apply(s.water); koi.apply(s.water); gravel.setPonds(s.water.ponds); app.shadowDirty = true;
    }
    water.update(dt, env);
    koi.update(dt, t, water);
    objects.update(dt, t, env, app.maxLights);
    animals.update(dt, env, s);
    weather.update(dt, t, env, s);
    gravel.update();
    audio.update(raw, audioEnv(env, s));
    director.update(dt);
    if (s.settings.theme === 'garden') app.applyTheme?.();
    // Shadows re-render on demand. Outside the active mode, sun movement updates them at most twice a second.
    if (env.shadowMoved) sunShadowPending = true;
    const now = performance.now();
    const sunDue = sunShadowPending && (app.power === 'active' || now - sunShadowAt > 500);
    if (sunDue || app.shadowDirty) {
      renderer.shadowMap.needsUpdate = true;
      app.shadowDirty = false;
      if (sunDue) { sunShadowPending = false; sunShadowAt = now; }
    }
  }
  if (!director.active) { fly(raw); controls.update(); }
  renderer.render(scene, camera);
  pip.capture(false, dt);
}
/** A step unless paused with nothing to redraw (camera still, no edits). Used by rAF and the PiP worker. */
function tick() {
  if (app.userPaused && !app.needsRender) { clock.getDelta(); return false; }
  app.needsRender = false;
  step();
  return true;
}
app.tick = tick;

// ---------- power modes ----------
// active: as configured · unfocused: window visible but not in use (30 fps, slightly lower res)
// pip: picture in picture (24 fps) · hidden: nothing runs (rAF stops); only sound may tick.
const MODE_CAP = { active: 0, unfocused: 30, pip: 24, hidden: 0 };
function effectiveCap() {
  const a = app.gfx?.fps || 0, b = MODE_CAP[app.power] || 0;
  return a && b ? Math.min(a, b) : a || b;
}
let focused = document.hasFocus(), hovered = true;
function updatePower() {
  const p = pip.active ? 'pip' : document.hidden ? 'hidden' : !focused && !hovered ? 'unfocused' : 'active';
  if (p === app.power) return;
  const prev = app.power;
  app.power = p;
  perf.t0 = 0; perf.frames = 0; perf.low = 0; perf.high = 0;
  app.powerScale = p === 'unfocused' ? 0.85 : 1;
  if (app.gfx) app.applyPixelRatio(); else resize();
  if (p === 'hidden') enterHidden();
  else if (prev === 'hidden') leaveHidden();
  clock.getDelta(); // the time away doesn't count: the garden picks up where it left off
  app.needsRender = true;
}
app.updatePower = updatePower;
document.addEventListener('visibilitychange', () => {
  if (app.power === 'pip' && app.gfx) app.applyPixelRatio(); // switch between window-size and stream-size rendering
  updatePower();
});
// While paused, any interaction with the 3D view asks for a redraw.
for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'wheel']) canvas.addEventListener(ev, () => { app.needsRender = true; }, { passive: true });
window.addEventListener('focus', () => { focused = true; updatePower(); });
window.addEventListener('blur', () => { focused = false; updatePower(); });
// Hovering the page counts as in use (a garden on a second monitor wakes up under the mouse).
document.addEventListener('pointermove', () => { if (!hovered) { hovered = true; updatePower(); } }, { passive: true });
document.documentElement.addEventListener('pointerleave', () => { hovered = false; updatePower(); });

// Hidden tab: either keep the ambience going with a cheap 4x/second audio-only tick, or pause it.
let audioAt = 0;
const audioTicker = makeTicker(() => {
  if (app.power !== 'hidden' || !store.s) return;
  const now = performance.now();
  audio.update((now - audioAt) / 1000, audioEnv(app.env, store.s));
  audioAt = now;
});
function enterHidden() {
  if (!audio.enabled || !store.s) return;
  if (store.s.settings.bgSound === 'pause') audio.pauseBackground();
  else { audioAt = performance.now(); audioTicker.start(250); }
}
function leaveHidden() {
  audioTicker.stop();
  audio.resumeBackground();
}

// Frame-rate cap: skip animation frames until the interval has passed (keeps the average rate exact).
let nextFrame = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (app.power === 'hidden') return; // (rAF normally stops by itself in hidden tabs)
  if (app.power === 'pip' && document.hidden) return; // the PiP worker drives frames
  const cap = effectiveCap();
  if (cap) {
    const interval = 1000 / cap;
    if (now < nextFrame - 1.5) return;
    nextFrame = Math.max(nextFrame + interval, now);
  }
  if (tick()) monitor(now);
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
  // Only tune resolution in normal use: capped modes and pause would read as "too slow".
  if (g.scale !== 'auto' || now < perf.settleUntil || app.power !== 'active' || app.userPaused) return;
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

window.addEventListener('pagehide', () => store.s && saveNow(store.s));
document.addEventListener('visibilitychange', () => { if (document.hidden && store.s) saveNow(store.s); });

resize();
boot().then(() => requestAnimationFrame(frame));

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e)));
}
