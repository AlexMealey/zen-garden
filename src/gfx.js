// Graphics presets and first-run hardware detection.

export const PRESETS = {
  //          max pixel ratio  render scale  shadows    lantern lights  particles  MSAA  fps cap (0 = none)
  high:     { cap: 1.5,  scale: 'auto', shadows: 'soft',   lights: 4, particles: 1,    aa: true,  fps: 0 },
  balanced: { cap: 1.0,  scale: 'auto', shadows: 'simple', lights: 2, particles: 0.6,  aa: true,  fps: 60 },
  low:      { cap: 0.75, scale: 'auto', shadows: 'off',    lights: 0, particles: 0.35, aa: false, fps: 30 },
};
export const PRESET_LABELS = { high: 'High', balanced: 'Balanced', low: 'Low' };

export const gfxFrom = (preset, showFps = false) => ({ preset, ...PRESETS[preset], showFps });

/** Which preset (if any) these settings match exactly. */
export function matchPreset(g) {
  for (const [name, p] of Object.entries(PRESETS)) {
    if (Object.keys(p).every((k) => g[k] === p[k])) return name;
  }
  return 'custom';
}

let detected = null;
/** Guess a sensible preset from the GPU name, screen and CPU count (cached, runs once). */
export function detectPreset() {
  if (detected) return detected;
  detected = 'high';
  try {
    const small = matchMedia('(max-width: 720px)').matches || matchMedia('(pointer: coarse)').matches;
    let gpu = '';
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      gpu = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)).toLowerCase();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    const cores = navigator.hardwareConcurrency || 4;
    if (small || /mali|adreno|powervr|swiftshader|llvmpipe|software/.test(gpu)) detected = 'low';
    else if (/intel|uhd|iris|hd graphics|radeon\(tm\) graphics|vega \d+ graphics/.test(gpu) || cores <= 4) detected = 'balanced';
  } catch { detected = 'balanced'; }
  return detected;
}
