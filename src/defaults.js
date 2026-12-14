import { straightLines, rockRipples } from './patterns.js';
import { gfxFrom, detectPreset } from './gfx.js';
import { defaultWater } from './waterlayout.js';


export function defaultState({ withStrokes = true } = {}) {
  let id = 1;
  const o = (type, x, z, r = 0, s = 1, v = 1) => ({ id: id++, type, x, z, r, s, v });
  const s = {
    v: 1,
    tree: {
      seed: 7, height: 1.0, thick: 0.08, curve: 0.55, depth: 4, spread: 52, droop: 0.35, twist: 0.4,
      density: 0.8, pad: 0.95, leafStyle: 'cloud', leafColor: null, pot: 'rect', potColor: '#3f5a6b',
      x: -1.3, z: -0.9, r: 0.3, edits: {},
    },
    strokes: [],
    objects: [
      o('boulder', -3.55, 1.75, 0.6, 1.05, 2),
      o('rock', -2.75, 2.55, 2.1, 1.25, 3),
      o('rock', -2.05, 3.3, 4.0, 0.7, 5),
      o('moss', -3.3, 2.55, 0, 1.25, 1),
      o('slab', 0.9, 2.6, 0.4, 0.9, 4),
      o('lantern', 1.15, -3.55, 0.3, 1, 1),
      o('lantern', 4.15, 4.1, -0.6, 0.9, 2),
      o('moss', 0.55, -3.9, 0, 1, 2),
      o('bamboo', -4.3, -4.3, 0, 1, 1),
      o('bamboo', -3.4, -4.55, 1, 0.85, 2),
      o('shrub', -4.25, -1.6, 0, 1, 1),
      o('shrub', 2.0, -4.35, 0, 0.8, 2),
      o('maple', 4.25, -2.65, 0, 1, 3),
      o('bridge', 3.68, -1.25, 1.95, 1, 1),
      o('basin', 0.85, 0.7, 0, 1, 1),
      o('stone', 0.2, 4.45, 0.2, 1, 1),
      o('stone', -0.25, 3.75, 1.2, 0.9, 2),
      o('stone', 0.05, 3.05, 2.4, 1, 3),
      o('stone', -0.1, 2.3, 0.7, 0.85, 4),
    ],
    // a red panda near the maple, a giant panda near the bamboo and a capybara family by the pond
    animals: [
      { id: id++, type: 'redPanda', x: 2.7, z: -3.3, r: 2.2 },
      { id: id++, type: 'giantPanda', x: -2.5, z: -3.2, r: -1.2 },
      { id: id++, type: 'capybara', x: 1.0, z: 4.1, r: 1.4 },
      { id: id++, type: 'capybara', x: 3.6, z: 4.0, r: -1.8 },
      { id: id++, type: 'capybaraPup', x: 2.2, z: 4.25, r: 1.6 },
    ],
    water: defaultWater(),
    sky: { hour: 16.6, auto: false, speed: 1 },
    season: 'spring',
    weather: 'clear',
    ambience: true,
    nextId: 0,
    settings: {
      gfx: gfxFrom(detectPreset()), sound: false, volume: 0.6, bgSound: 'keep',
      theme: 'system',                 // system | light | dark | garden (follows day and night)
      drift: { len: 20, hideUI: true }, // auto camera: seconds per shot, fade controls when idle
      rake: { tool: 'rake', w: 0.6, n: 5, rings: 4 },
    },
  };
  s.nextId = id;
  if (withStrokes) s.strokes = [...straightLines(0.6, 5, 'x'), ...rockRipples(s, 0.5, 5, 3)];
  return s;
}
