// Fixed garden layout + object catalogue metadata (no three.js here, so it is cheap to import anywhere).

export const HALF = 5;                          // courtyard is 10 x 10 m
export const POND = { x: 2.3, z: 2.15, r: 1.35 };
export const STREAM_PTS = [[4.45, -4.35], [3.55, -3.15], [4.05, -1.85], [3.2, -0.6], [2.75, 0.85]];
export const PLINTH_R = 0.62;

// radius: footprint (m); h: rough height (m), used by the auto camera to avoid flying through things
export const CATALOG = {
  rock:    { label: 'Rock',          icon: '●', radius: 0.5,  ripple: true, h: 0.5 },
  boulder: { label: 'Tall rock',     icon: '▲', radius: 0.45, ripple: true, h: 1.0 },
  slab:    { label: 'Flat rock',     icon: '▬', radius: 0.55, ripple: true, h: 0.3 },
  lantern: { label: 'Lantern',       icon: '⌂', radius: 0.32, h: 1.1 },
  moss:    { label: 'Moss mound',    icon: '◠', radius: 0.6, h: 0.3 },
  shrub:   { label: 'Azalea',        icon: '✿', radius: 0.5, h: 0.6 },
  bamboo:  { label: 'Bamboo',        icon: '|||', radius: 0.45, h: 2.7 },
  maple:   { label: 'Maple',         icon: '❦', radius: 0.55, h: 1.7 },
  stone:   { label: 'Stepping stone', icon: '○', radius: 0.28, h: 0.1 },
  bridge:  { label: 'Bridge',        icon: '⌒', radius: 0.8, h: 0.7 },
  basin:   { label: 'Water basin',   icon: '◎', radius: 0.32, h: 0.45 },
};

export const inCourt = (x, z, m = 0.25) => Math.abs(x) < HALF - m && Math.abs(z) < HALF - m;
export const inPond = (x, z, pad = 0) => Math.hypot(x - POND.x, z - POND.z) < POND.r + pad;
