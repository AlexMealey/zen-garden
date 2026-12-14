// Fixed garden layout + object catalogue metadata (no three.js here, so it is cheap to import anywhere).

export const HALF = 5;                          // courtyard is 10 x 10 m
// Ponds and streams are editable and live in state.water (see waterlayout.js).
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

// Animals (see animals.js). radius: personal space (m); h: rough height (m), for the auto camera.
export const SPECIES = {
  redPanda:   { label: 'Red panda',   plural: 'Red pandas',   icon: '🦊', max: 4, radius: 0.17, h: 0.34 },
  giantPanda: { label: 'Giant panda', plural: 'Giant pandas', icon: '🐼', max: 3, radius: 0.34, h: 0.62 },
  capybara:    { label: 'Capybara',     plural: 'Capybaras',     icon: '🦫', max: 4, radius: 0.29, h: 0.44 },
  capybaraPup: { label: 'Capybara pup', plural: 'Capybara pups', icon: '🐾', max: 4, radius: 0.15, h: 0.22 },
};

/** Footprint radius (m) of a placed object, including its size and (for bridges) its length. */
export const footprint = (o) => (o.type === 'bridge' ? (o.len || 1.5) / 2 + 0.05 : CATALOG[o.type]?.radius || 0.4) * (o.s || 1);

export const inCourt = (x, z, m = 0.25) => Math.abs(x) < HALF - m && Math.abs(z) < HALF - m;
