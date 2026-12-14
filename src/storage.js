import { defaultState } from './defaults.js';
import { gfxFrom, PRESETS } from './gfx.js';
import { defaultWater } from './waterlayout.js';

const KEY = 'zen-garden-v1';

export function loadLocal() {
  try { const t = localStorage.getItem(KEY); return t ? normalize(JSON.parse(t)) : null; } catch { return null; }
}

let timer = 0;
export function saveSoon(state) {
  clearTimeout(timer);
  timer = setTimeout(() => saveNow(state), 700);
}
export function saveNow(state) {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { console.warn('save failed', e); }
}
export function clearLocal() { try { localStorage.removeItem(KEY); } catch {} }

/** Fill any missing keys from defaults (older saves, partial share links). */
export function normalize(s) {
  const d = defaultState({ withStrokes: false });
  const out = { ...d, ...s };
  for (const k of ['tree', 'sky', 'settings']) out[k] = { ...d[k], ...(s[k] || {}) };
  // Water: older saves had one fixed pond and stream (water = { koi, koiStyle, lilies, lotus, flow }).
  const w = s.water || {};
  out.water = Array.isArray(w.ponds) ? { ...w, flow: w.flow ?? 1, streams: Array.isArray(w.streams) ? w.streams : [] } : defaultWater(w);
  out.water.nextId = Math.max(out.water.nextId || 1, ...out.water.ponds.map((p) => p.id + 1), ...out.water.streams.map((p) => p.id + 1));
  out.settings.rake = { ...d.settings.rake, ...((s.settings || {}).rake || {}) };
  out.settings.drift = { ...d.settings.drift, ...((s.settings || {}).drift || {}) };
  // Older saves had settings.quality = 'high' | 'low' instead of graphics settings.
  const ss = s.settings || {};
  const oldGfx = !ss.gfx && PRESETS[ss.quality] ? gfxFrom(ss.quality) : null;
  out.settings.gfx = { ...d.settings.gfx, ...(oldGfx || ss.gfx || {}) };
  delete out.settings.quality;
  out.strokes = Array.isArray(s.strokes) ? s.strokes : [];
  out.objects = Array.isArray(s.objects) ? s.objects : d.objects;
  // Saves from before the animals arrived get the default pair (with ids that don't clash).
  if (!Array.isArray(s.animals)) {
    out.animals = d.animals.map((a) => ({ ...a, id: out.nextId++ }));
  }
  return out;
}

/** The part of the state worth sharing (no device settings). */
export function shareable(s) {
  const { settings, ...rest } = s;
  return rest;
}

const b64url = (bytes) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64url = (str) => {
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export async function encodeShare(obj) {
  const json = JSON.stringify(obj);
  if ('CompressionStream' in window) {
    const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('deflate'));
    return 'z' + b64url(new Uint8Array(await new Response(stream).arrayBuffer()));
  }
  return 'j' + b64url(new TextEncoder().encode(json));
}

export async function decodeShare(str) {
  const bytes = unb64url(str.slice(1));
  if (str[0] === 'z') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    return normalize(JSON.parse(await new Response(stream).text()));
  }
  return normalize(JSON.parse(new TextDecoder().decode(bytes)));
}

export function downloadJSON(obj, name) {
  const blob = new Blob([JSON.stringify(obj, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function pickJSONFile() {
  return new Promise((resolve, reject) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'application/json,.json';
    inp.onchange = async () => {
      try { resolve(normalize(JSON.parse(await inp.files[0].text()))); } catch (e) { reject(e); }
    };
    inp.click();
  });
}
