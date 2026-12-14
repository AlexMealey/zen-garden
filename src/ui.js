import { LEAF_STYLES, SEASON_LEAF, POT_COLORS } from './bonsai.js';
import { CATALOG, SPECIES } from './layout.js';
import { straightLines, waves, rockRipples } from './patterns.js';
import { defaultState } from './defaults.js';
import { encodeShare, shareable, downloadJSON, pickJSONFile, saveNow } from './storage.js';
import { fmtHour } from './util.js';
import { PRESET_LABELS, gfxFrom, matchPreset } from './gfx.js';
import { LIMITS, settlePond, streamPath } from './waterlayout.js';

const TABS = [
  ['tree', 'Tree'], ['gravel', 'Gravel'], ['objects', 'Objects'], ['water', 'Water'], ['animals', 'Animals'], ['sky', 'Sky'], ['settings', '⚙'],
];
const TAB_MODE = { tree: 'shape', gravel: 'rake', objects: 'place', water: 'place' };
const MODE_TAB = { shape: 'tree', rake: 'gravel', place: 'objects' };

// ---------- tiny DOM helpers ----------
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
};
const section = (title, ...kids) => h('div', { class: 'section' }, title ? h('h3', {}, title) : null, ...kids);
const note = (t) => h('p', { class: 'note' }, t);

function slider(label, value, { min, max, step = 0.01, fmt = (v) => v, onInput, onChange }) {
  const out = h('output', {}, fmt(value));
  const inp = h('input', { type: 'range', min, max, step, value });
  inp.addEventListener('input', () => { const v = +inp.value; out.textContent = fmt(v); onInput?.(v); });
  inp.addEventListener('change', () => onChange?.(+inp.value));
  const el = h('div', { class: 'slider' }, h('div', { class: 'lab' }, h('span', {}, label), out), inp);
  el.set = (v) => { inp.value = v; out.textContent = fmt(v); };
  return el;
}
function seg(options, value, onPick) {
  const el = h('div', { class: 'seg' });
  for (const [v, label] of options) {
    el.append(h('button', { class: v === value ? 'on' : '', onclick: () => {
      el.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
      el.querySelector(`[data-v="${v}"]`).classList.add('on');
      onPick(v);
    }, 'data-v': v }, label));
  }
  return el;
}
function toggle(label, checked, onChange) {
  const inp = h('input', { type: 'checkbox' });
  inp.checked = checked;
  inp.addEventListener('change', () => onChange(inp.checked));
  return h('div', { class: 'row' }, h('label', {}, label), h('label', { class: 'toggle' }, inp, h('span')));
}
const btn = (label, onclick, cls = '') => h('button', { class: 'btn ' + cls, onclick }, label);

export function setupUI(app) {
  const { store, bonsai } = app;
  const panel = document.getElementById('panel');
  const tabsEl = panel.querySelector('.tabs');
  const body = panel.querySelector('.tabbody');
  let tab = 'tree';
  let selectedBranch = null;
  let installEvt = null;
  let advancedOpen = false;
  const S = () => store.s;

  // Live update helpers: `live` re-applies a section without an undo step; `done` records one.
  const live = (section) => store.changed(section, 'ui');
  const done = (section) => { if (section) store.changed(section, 'ui'); store.commit(); };

  // ---------- modes ----------
  const modeBtns = document.querySelectorAll('#topbar [data-mode]');
  function mode(m, fromTab = false) {
    app.setMode(m);
    modeBtns.forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
    if (!fromTab && MODE_TAB[m] && tab !== MODE_TAB[m]) showTab(MODE_TAB[m], true);
    if (m === 'shape') app.focusTree();
  }
  modeBtns.forEach((b) => b.addEventListener('click', () => mode(b.dataset.mode)));

  // ---------- tabs ----------
  for (const [id, label] of TABS) {
    tabsEl.append(h('button', { 'data-tab': id, onclick: () => showTab(id) }, label));
  }
  function showTab(id, fromMode = false, open = true) {
    tab = id;
    tabsEl.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === id));
    if (open) panel.classList.add('open');
    if (!fromMode) {
      const m = TAB_MODE[id] || (app.mode === 'view' ? 'view' : 'view');
      if (m !== app.mode) mode(m, true);
    }
    render();
  }

  // ---------- Graphics settings ----------
  function graphicsSection(st) {
    const g = st.gfx;
    const preset = matchPreset(g);
    const set = (patch) => {
      st.gfx = { ...g, ...patch };
      st.gfx.preset = matchPreset(st.gfx);
      live('settings');
      render();
    };
    const opt = (label, key, options) => h('div', { class: 'opt' }, h('div', { class: 'lab' }, label),
      seg(options, g[key], (v) => set({ [key]: v })));
    const presets = [...Object.entries(PRESET_LABELS)];
    if (preset === 'custom') presets.push(['custom', 'Custom']);
    const adv = h('details', { class: 'adv' }, h('summary', {}, 'Advanced'),
      opt('Render scale', 'scale', [['auto', 'Auto'], [1, '100%'], [0.75, '75%'], [0.5, '50%']]),
      note('Auto lowers the resolution a little when frames get slow, and raises it again when they recover.'),
      opt('Sharpness limit', 'cap', [[2, 'Retina'], [1.5, '1.5×'], [1, '1×'], [0.75, '0.75×']]),
      opt('Shadows', 'shadows', [['soft', 'Soft'], ['simple', 'Simple'], ['off', 'Off']]),
      opt('Lantern lights', 'lights', [[4, '4'], [2, '2'], [0, 'Glow only']]),
      opt('Particles', 'particles', [[1, 'All'], [0.6, 'Fewer'], [0.35, 'Few']]),
      opt('Frame rate', 'fps', [[0, 'Unlimited'], [60, '60'], [30, '30']]),
      toggle('Antialiasing', g.aa, (v) => set({ aa: v })),
      g.aa !== app.aaAtStart ? h('div', { class: 'row' }, note('Antialiasing changes after a reload.'), btn('Reload', () => { saveNow(S()); location.reload(); })) : null,
      toggle('Show FPS', !!g.showFps, (v) => set({ showFps: v })),
    );
    adv.open = advancedOpen;
    adv.addEventListener('toggle', () => { advancedOpen = adv.open; });
    return section('Graphics',
      seg(presets, preset, (v) => { if (v !== 'custom') { st.gfx = gfxFrom(v, g.showFps); live('settings'); render(); } }),
      note('Balanced and Low are lighter on laptops and phones: smaller shadows, fewer lights and a capped frame rate.'),
      adv,
    );
  }

  function render() {
    const scroll = body.scrollTop;
    body.replaceChildren(...({ tree: treeTab, gravel: gravelTab, objects: objectsTab, water: waterTab, animals: animalsTab, sky: skyTab, settings: settingsTab })[tab]());
    body.scrollTop = scroll;
  }

  // ---------- Tree ----------
  function treeTab() {
    const t = S().tree;
    const p = (key, label, min, max, step, fmt) => slider(label, t[key], {
      min, max, step, fmt, onInput: (v) => { t[key] = v; live('tree'); }, onChange: () => done(),
    });
    const sel = selectedBranch;
    const e = sel ? t.edits[sel] || {} : {};
    const leafColor = t.leafColor || SEASON_LEAF[t.leafStyle][S().season];
    const swatches = h('div', { class: 'swatches' },
      ...['#4f8a3c', '#8dbd58', '#2f5e3a', '#cf6a2c', '#c8372d', '#f4b3c6', '#e3c24a', '#9a7ec8'].map((c) =>
        h('button', { style: `background:${c}`, class: t.leafColor === c ? 'on' : '', title: c, onclick: () => { t.leafColor = c; done('tree'); render(); } })),
      (() => { const i = h('input', { type: 'color', value: leafColor, title: 'Custom colour' }); i.addEventListener('input', () => { t.leafColor = i.value; live('tree'); }); i.addEventListener('change', () => { done(); render(); }); return i; })(),
    );
    return [
      section('Shape the tree',
        note(app.mode === 'shape' ? 'Tap a branch to select it, then drag to bend it. Drag empty space to look around.' : 'Switch to Shape mode to bend branches.'),
        h('div', { class: 'btns' },
          btn('✂ Prune', () => { if (!sel) return; (t.edits[sel] = t.edits[sel] || {}).p = 1; selectedBranch = null; done('tree'); render(); }, sel ? 'danger' : ''),
          btn('🌱 Grow', () => { if (!sel) return; const ed = (t.edits[sel] = t.edits[sel] || {}); ed.g = Math.min(4, (ed.g || 0) + 1); done('tree'); }),
          btn('↺ Straighten', () => { if (!sel || !e.q) return; delete t.edits[sel].q; done('tree'); }),
        ),
        sel ? note(`Selected branch ${sel}${e.g ? ` · ${e.g} grown` : ''}`) : note('No branch selected.'),
        h('div', { class: 'btns' },
          btn('Undo all shaping', () => { t.edits = {}; selectedBranch = null; done('tree'); render(); }),
          btn('◎ Focus tree', () => app.focusTree()),
        ),
      ),
      section('Leaves',
        seg(Object.entries(LEAF_STYLES), t.leafStyle, (v) => { t.leafStyle = v; done('tree'); render(); }),
        h('div', { class: 'row' }, h('label', {}, 'Colour'), btn(t.leafColor ? 'Follow season' : 'Seasonal ✓', () => { t.leafColor = null; done('tree'); render(); })),
        swatches,
        p('density', 'Foliage density', 0.3, 1.8, 0.05, (v) => Math.round(v * 100) + '%'),
        p('pad', 'Pad size', 0.5, 1.6, 0.05, (v) => Math.round(v * 100) + '%'),
      ),
      section('Growth',
        p('height', 'Height', 0.6, 1.6, 0.02, (v) => v.toFixed(2) + ' m'),
        p('thick', 'Trunk thickness', 0.04, 0.15, 0.005, (v) => Math.round(v * 100) + ' cm'),
        p('curve', 'Trunk curve', 0, 1.5, 0.05, (v) => Math.round(v * 100) + '%'),
        p('depth', 'Branch levels', 2, 5, 1, (v) => v),
        p('spread', 'Branch spread', 15, 85, 1, (v) => v + '°'),
        p('droop', 'Droop', 0, 1.2, 0.05, (v) => Math.round(v * 100) + '%'),
        p('twist', 'Twist', 0, 1.5, 0.05, (v) => Math.round(v * 100) + '%'),
        h('div', { class: 'btns' },
          btn('🎲 New tree', () => { t.seed = Math.floor(Math.random() * 99999); t.edits = {}; selectedBranch = null; done('tree'); render(); }, 'primary'),
          h('span', { class: 'note' }, 'seed ' + t.seed),
        ),
      ),
      section('Pot',
        seg([['rect', 'Rectangle'], ['oval', 'Oval'], ['round', 'Round']], t.pot, (v) => { t.pot = v; done('tree'); }),
        h('div', { class: 'swatches', style: 'margin-top:10px' }, ...POT_COLORS.map((c) =>
          h('button', { style: `background:${c}`, class: t.potColor === c ? 'on' : '', onclick: () => { t.potColor = c; done('tree'); render(); } }))),
      ),
    ];
  }

  // ---------- Gravel ----------
  function gravelTab() {
    const rk = S().settings.rake;
    const setPattern = (strokes) => { S().strokes = strokes; done('strokes'); };
    return [
      section('Rake tool',
        seg([['rake', 'Rake'], ['smooth', 'Smooth'], ['ripple', 'Ripples']], rk.tool, (v) => { rk.tool = v; live('settings'); render(); }),
        note(rk.tool === 'rake' ? 'Drag across the gravel to rake grooves.' : rk.tool === 'smooth' ? 'Drag to smooth the gravel flat again.' : 'Tap a rock, the tree or any spot to rake rings around it.'),
        slider('Rake width', rk.w, { min: 0.3, max: 1.2, step: 0.05, fmt: (v) => Math.round(v * 100) + ' cm', onInput: (v) => { rk.w = v; live('settings'); } }),
        rk.tool !== 'smooth' ? slider('Tines', rk.n, { min: 3, max: 8, step: 1, onInput: (v) => { rk.n = v; live('settings'); } }) : null,
        rk.tool === 'ripple' ? slider('Rings', rk.rings, { min: 1, max: 7, step: 1, onInput: (v) => { rk.rings = v; live('settings'); } }) : null,
      ),
      section('Patterns',
        note('These replace the whole raked surface (you can undo).'),
        h('div', { class: 'btns' },
          btn('Lines + ripples', () => setPattern([...straightLines(rk.w, rk.n, 'x'), ...rockRipples(S(), Math.min(rk.w, 0.55), rk.n, 3)]), 'primary'),
          btn('Straight lines', () => setPattern(straightLines(rk.w, rk.n, 'x'))),
          btn('Cross lines', () => setPattern(straightLines(rk.w, rk.n, 'z'))),
          btn('Waves', () => setPattern(waves(rk.w, rk.n))),
          btn('Waves + ripples', () => setPattern([...waves(rk.w, rk.n), ...rockRipples(S(), Math.min(rk.w, 0.55), rk.n, 3)])),
          btn('Smooth all', () => setPattern([]), 'danger'),
        ),
        note(`${S().strokes.length} strokes`),
      ),
    ];
  }

  // ---------- Objects ----------
  function objectsTab() {
    const s = S();
    const grid = h('div', { class: 'catalog' }, ...Object.entries(CATALOG).map(([k, c]) =>
      h('button', { class: app.armed === k ? 'on' : '', onclick: () => {
        app.armed = app.armed === k ? null : k;
        if (app.mode !== 'place') mode('place');
        render();
      } }, h('span', {}, c.icon), c.label)));
    const armedLabel = (CATALOG[app.armed] || SPECIES[app.armed])?.label || app.armed;
    const kids = [section('Add to the garden',
      note(app.armed ? `Tap the ground to place a ${String(armedLabel).toLowerCase()}. Tap the item again to stop.` : 'Pick an item, then tap the ground. Drag anything (the bonsai, ponds, streams and animals too) to move it.'),
      grid,
      h('div', { class: 'catalog', style: 'margin-top:6px' }, ...Object.entries(SPECIES).map(([k, c]) =>
        h('button', { class: app.armed === k ? 'on' : '', onclick: () => {
          app.armed = app.armed === k ? null : k;
          if (app.mode !== 'place') mode('place');
          render();
        } }, h('span', {}, c.icon), c.label))))];
    const id = app.selectedObj;
    const wsel = app.parseSel?.(id);
    if (wsel?.kind === 'animal') kids.push(animalPanel(wsel.id));
    else if (wsel) kids.push(waterPanel(wsel));
    const o = id != null && id !== 'tree' ? s.objects.find((x) => x.id === id) : null;
    if (o) {
      kids.push(section('Selected',
        h('div', { class: 'selbox' },
          h('h4', {}, CATALOG[o.type].label),
          h('div', { class: 'btns' },
            btn('⟲', () => rotateSelected(-0.3927)), btn('⟳', () => rotateSelected(0.3927)),
            btn('🎲 Reshape', () => { o.v = 1 + Math.floor(Math.random() * 50); done('objects'); }),
            btn('⧉ Duplicate', () => {
              const c = { ...o, id: s.nextId++, x: Math.min(4.6, o.x + 0.6), z: Math.min(4.6, o.z + 0.4) };
              s.objects.push(c); done('objects'); app.selectObject(c.id);
            }),
            btn('🗑 Delete', () => deleteSelected(), 'danger'),
          ),
          slider('Size', o.s || 1, { min: 0.4, max: 2.2, step: 0.05, fmt: (v) => Math.round(v * 100) + '%',
            onInput: (v) => { o.s = v; live('objects'); }, onChange: () => done() }),
          o.type === 'bridge' ? slider('Length', o.len || 1.5, { min: 1, max: 3.2, step: 0.05, fmt: (v) => v.toFixed(2) + ' m',
            onInput: (v) => { o.len = v; live('objects'); }, onChange: () => done() }) : null,
          o.type === 'bridge' ? slider('Width', o.w || 0.62, { min: 0.4, max: 1, step: 0.02, fmt: (v) => Math.round(v * 100) + ' cm',
            onInput: (v) => { o.w = v; live('objects'); }, onChange: () => done() }) : null,
          note('Shift + scroll or Z / X also rotates it. Delete removes it.'),
        )));
    } else if (id === 'tree') {
      kids.push(section('Selected', h('div', { class: 'selbox' }, h('h4', {}, 'Bonsai'),
        h('div', { class: 'btns' },
          btn('⟲', () => { S().tree.r = (S().tree.r || 0) - 0.3927; done('tree'); }),
          btn('⟳', () => { S().tree.r = (S().tree.r || 0) + 0.3927; done('tree'); }),
          btn('Edit tree →', () => mode('shape'))))));
    }
    return kids;
  }
  function rotateSelected(da) {
    const wsel = app.parseSel?.(app.selectedObj);
    if (wsel?.kind === 'animal') return; // animals choose their own way
    const o = wsel ? (wsel.kind === 'pond' ? app.waterItem('pond', wsel.id) : null) : S().objects.find((x) => x.id === app.selectedObj);
    if (!o) return;
    if (wsel) { o.rot = Math.round(((o.rot || 0) + da) * 1000) / 1000; settlePond(S().water, o, S().tree); live('water'); }
    else { o.r = Math.round(((o.r || 0) + da) * 1000) / 1000; live('objects'); }
    clearTimeout(rotateSelected.t);
    rotateSelected.t = setTimeout(() => store.commit(), 400);
  }
  function deleteSelected() {
    const s = S();
    const wsel = app.parseSel?.(app.selectedObj);
    if (wsel?.kind === 'animal') { removeAnimal(wsel.id); return; }
    if (wsel) {
      const w = s.water;
      if (wsel.kind === 'pond') {
        w.ponds = w.ponds.filter((p) => p.id !== wsel.id);
        for (const st of w.streams) if (st.pond === wsel.id) st.pond = 'auto';
      } else w.streams = w.streams.filter((st) => st.id !== wsel.id);
      app.selectObject(null);
      done('water');
      render();
      return;
    }
    const i = s.objects.findIndex((x) => x.id === app.selectedObj);
    if (i < 0) return;
    s.objects.splice(i, 1);
    app.selectObject(null);
    done('objects');
  }

  // ---------- Water ----------
  const KOI_STYLES = [['mixed', 'Mixed'], ['kohaku', 'Kohaku'], ['ogon', 'Ogon'], ['showa', 'Showa'], ['tancho', 'Tancho']];
  const feedPond = (p) => app.koi.feed(p.x + (Math.random() - 0.5) * 0.6, p.z + (Math.random() - 0.5) * 0.6, app.water.surfaceY());

  /** Settings for the selected pond or stream (shown in the Objects and Water tabs). */
  function waterPanel(sel) {
    const w = S().water;
    const item = app.waterItem(sel.kind, sel.id);
    if (!item) return null;
    if (sel.kind === 'pond') {
      const p = item, n = w.ponds.indexOf(p) + 1;
      const shaped = p.shape !== 'round';
      return section('Selected', h('div', { class: 'selbox' },
        h('h4', {}, `Pond ${n}`),
        slider('Size', p.r, { min: LIMITS.rMin, max: LIMITS.rMax, step: 0.05, fmt: (v) => v.toFixed(2) + ' m',
          onInput: (v) => { p.r = v; settlePond(w, p, S().tree); live('water'); }, onChange: () => done() }),
        seg([['round', 'Round'], ['oval', 'Oval'], ['organic', 'Organic']], p.shape, (v) => { p.shape = v; settlePond(w, p, S().tree); done('water'); render(); }),
        p.shape === 'oval' ? slider('Stretch', p.stretch || 1.4, { min: 1.05, max: 2.2, step: 0.05, fmt: (v) => v.toFixed(2) + '×',
          onInput: (v) => { p.stretch = v; settlePond(w, p, S().tree); live('water'); }, onChange: () => done() }) : null,
        h('div', { class: 'btns' },
          shaped ? btn('⟲', () => rotateSelected(-0.3927)) : null,
          shaped ? btn('⟳', () => rotateSelected(0.3927)) : null,
          p.shape === 'organic' ? btn('🎲 Reshape', () => { p.seed = 1 + Math.floor(Math.random() * 90); settlePond(w, p, S().tree); done('water'); }) : null,
          btn('🗑 Delete pond', () => deleteSelected(), 'danger'),
        ),
        note(`Drag the pond to move it; drag the white handle to resize${shaped ? ' and turn' : ''} it.`),
        h('h4', {}, 'Koi & plants'),
        slider('Number of koi', p.koi, { min: 0, max: 12, step: 1, onInput: (v) => { p.koi = v; live('water'); }, onChange: () => done() }),
        seg(KOI_STYLES, p.koiStyle, (v) => { p.koiStyle = v; done('water'); }),
        slider('Lily pads', p.lilies, { min: 0, max: 12, step: 1, onInput: (v) => { p.lilies = v; live('water'); }, onChange: () => done() }),
        toggle('Lotus flowers', p.lotus, (v) => { p.lotus = v; done('water'); }),
        h('div', { class: 'btns' }, btn('🍙 Feed these koi', () => feedPond(p), 'primary')),
      ));
    }
    const st = item, n = w.streams.indexOf(st) + 1;
    const bendIns = () => {
      // add a bend in the middle of the longest stretch
      const P = streamPath(w, st, 70);
      const ctrl = [st.src, ...st.pts, ...(P.target ? [P.pts[P.pts.length - 1]] : [])];
      let bi = 0, bl = -1;
      for (let i = 0; i < ctrl.length - 1; i++) {
        const l = Math.hypot(ctrl[i + 1][0] - ctrl[i][0], ctrl[i + 1][1] - ctrl[i][1]);
        if (l > bl) { bl = l; bi = i; }
      }
      const m = [(ctrl[bi][0] + ctrl[bi + 1][0]) / 2, (ctrl[bi][1] + ctrl[bi + 1][1]) / 2].map((v) => Math.round(v * 100) / 100);
      st.pts.splice(bi, 0, m);
      done('water'); render();
    };
    const bendDel = () => { st.pts.splice(Math.floor((st.pts.length - 1) / 2), 1); done('water'); render(); };
    return section('Selected', h('div', { class: 'selbox' },
      h('h4', {}, `Stream ${n}`),
      slider('Width', st.w, { min: LIMITS.wMin, max: LIMITS.wMax, step: 0.02, fmt: (v) => Math.round(v * 100) + ' cm',
        onInput: (v) => { st.w = v; live('water'); }, onChange: () => done() }),
      slider('Meander', st.meander || 0, { min: 0, max: 1, step: 0.05, fmt: (v) => Math.round(v * 100) + '%',
        onInput: (v) => { st.meander = v; live('water'); }, onChange: () => done() }),
      w.ponds.length
        ? h('div', { class: 'opt' }, h('div', { class: 'lab' }, 'Flows into'),
          seg([['auto', 'Nearest'], ...w.ponds.map((p, i) => [p.id, `Pond ${i + 1}`])], st.pond, (v) => { st.pond = v; done('water'); }))
        : note('There are no ponds, so it ends in a small stone pool.'),
      h('div', { class: 'btns' },
        st.pts.length < LIMITS.bends ? btn('+ Bend', bendIns) : null,
        st.pts.length > 1 ? btn('− Bend', bendDel) : null,
        btn('🗑 Delete stream', () => deleteSelected(), 'danger'),
      ),
      note('Drag the stream to move it. Drag the blue handle to move the waterfall and the white ones to reroute it.'),
    ));
  }

  function waterTab() {
    const s = S(), w = s.water;
    const sel = app.parseSel?.(app.selectedObj);
    const chips = (list, kind, label) => h('div', { class: 'btns' }, ...list.map((it, i) =>
      btn(`${label} ${i + 1}`, () => { mode('place', true); app.selectObject(`${kind}:${it.id}`); render(); }, sel && sel.kind === kind && sel.id === it.id ? 'primary' : '')));
    const arm = (kind, msg) => {
      mode('place', true);
      app.armed = app.armed === kind ? null : kind;
      if (app.armed) app.toast(msg);
      render();
    };
    const armBtn = (kind, label, msg) => btn(app.armed === kind ? 'Tap the ground…' : label, () => arm(kind, msg), app.armed === kind ? 'primary' : '');
    const bridges = s.objects.filter((o) => o.type === 'bridge');
    const kids = [];
    if (sel) kids.push(waterPanel(sel));
    kids.push(
      section('Ponds',
        w.ponds.length ? chips(w.ponds, 'pond', 'Pond') : note('No ponds. Streams end in a small stone pool.'),
        h('div', { class: 'btns' },
          w.ponds.length < LIMITS.ponds ? armBtn('pond', '+ Add pond', 'Tap the ground to place a pond') : null,
          w.ponds.length ? btn('Remove all ponds', () => {
            w.ponds = [];
            for (const st of w.streams) st.pond = 'auto';
            app.selectObject(null); done('water'); render();
          }, 'danger') : null)),
      section('Streams',
        w.streams.length ? chips(w.streams, 'stream', 'Stream') : note('No streams.'),
        h('div', { class: 'btns' },
          w.streams.length < LIMITS.streams ? armBtn('stream', '+ Add stream', 'Tap where the waterfall should be') : null,
          w.streams.length ? btn('Remove all streams', () => { w.streams = []; app.selectObject(null); done('water'); render(); }, 'danger') : null),
        w.streams.length ? slider('Stream flow', w.flow, { min: 0, max: 2, step: 0.05, fmt: (v) => Math.round(v * 100) + '%', onInput: (v) => { w.flow = v; live('water'); }, onChange: () => done() }) : null),
      section('Bridges',
        note(`${bridges.length ? `${bridges.length} bridge${bridges.length > 1 ? 's' : ''}. ` : ''}Drop a bridge on a stream or pond and it turns to cross it.`),
        h('div', { class: 'btns' },
          armBtn('bridge', '+ Add bridge', 'Tap a stream or pond to place a bridge'),
          bridges.length ? btn('Remove all bridges', () => {
            s.objects = s.objects.filter((o) => o.type !== 'bridge');
            if (bridges.some((b) => b.id === app.selectedObj)) app.selectObject(null);
            done('objects'); render();
          }, 'danger') : null)),
    );
    if (!sel && w.ponds.some((p) => p.koi > 0)) {
      kids.push(section('Koi', note('Select a pond to set its koi and lilies. In View mode, tap a pond to feed it.'),
        h('div', { class: 'btns' }, btn('🍙 Feed all koi', () => w.ponds.forEach(feedPond), 'primary'))));
    }
    return kids;
  }

  // ---------- Animals ----------
  // What the research says, in numbers (shown under each species).
  const FACTS = {
    redPanda: 'About 60 cm long plus a 40 cm ringed tail. Busiest at dawn and dusk, feeds on bamboo leaves for up to 13 hours a day, rests in trees, and climbs down head first.',
    giantPanda: 'About 1.5 m long and 75 cm at the shoulder. Eats bamboo sitting up for 10–14 hours a day, holding stalks with a “thumb” that is really a wrist bone, and sleeps most of the rest.',
    capybara: 'The largest rodent: about 1.2 m long, 55 cm at the shoulder and up to 65 kg, with no tail. Eyes, ears and nostrils sit high on the head so it can swim with only those showing. Rests by the water in the morning, cools off in it at midday and grazes in the evening.',
    capybaraPup: 'Born after about five months, up to eight in a litter, and grazing within a week. Pups stay close to the adults, swim with them and pile up against them to sleep. Each one picks the nearest adult capybara as its mother.',
  };
  const activityEls = new Map(); // animal id -> elements showing what it is doing
  const animalName = (a) => {
    const same = S().animals.filter((x) => x.type === a.type);
    return `${SPECIES[a.type].label}${same.length > 1 ? ' ' + (same.indexOf(a) + 1) : ''}`;
  };
  const activityOf = (id) => app.animals.get(id)?.activity || '…';
  const activitySpan = (id) => {
    const el = h('span', { class: 'note' }, activityOf(id));
    if (!activityEls.has(id)) activityEls.set(id, new Set());
    activityEls.get(id).add(el);
    return el;
  };
  app.animals.onActivity = (a) => {
    for (const el of activityEls.get(a.id) || []) {
      if (!el.isConnected) activityEls.get(a.id).delete(el);
      else el.textContent = a.activity;
    }
  };

  function addAnimal(type, x, z) {
    const s = S();
    if (s.animals.filter((a) => a.type === type).length >= SPECIES[type].max) { app.toast(`Up to ${SPECIES[type].max} ${SPECIES[type].plural.toLowerCase()}`); return null; }
    if (x == null) [x, z] = app.animals.freeSpot(type, 0, 0);
    else [x, z] = app.animals.settle(x, z, SPECIES[type].radius);
    const a = { id: s.nextId++, type, x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100, r: Math.round(Math.random() * 628) / 100 };
    s.animals.push(a);
    done('animals');
    if (app.mode === 'place') app.selectObject(`animal:${a.id}`);
    render();
    return a;
  }
  app.addAnimal = addAnimal;
  function removeAnimal(id) {
    const s = S();
    s.animals = s.animals.filter((a) => a.id !== id);
    if (app.selectedObj === `animal:${id}`) app.selectObject(null);
    done('animals');
    render();
  }
  function watchAnimal(id) {
    const a = app.animals.get(id);
    if (!a) return;
    app.director.stop();
    const { THREE } = app, sp = SPECIES[a.type];
    const target = new THREE.Vector3(a.x, a.y + sp.h * 0.5, a.z);
    const dir = app.camera.position.clone().sub(app.controls.target).setY(0).normalize();
    if (dir.lengthSq() < 0.1) dir.set(0, 0, 1);
    const far = Math.max(1, sp.h * 3.4);
    app.flyTo(target, target.clone().add(dir.multiplyScalar(far)).add(new THREE.Vector3(0, far * 0.45, 0)));
  }
  const pokeLabel = (type) => ({ redPanda: '👋 Startle', giantPanda: '🙃 Roll over' })[type] || '👆 Tap';

  /** The selected animal (Objects tab, in Place mode). */
  function animalPanel(id) {
    const a = S().animals.find((x) => x.id === id);
    if (!a) return null;
    return section('Selected', h('div', { class: 'selbox' },
      h('h4', {}, animalName(a)),
      activitySpan(id),
      h('div', { class: 'btns' },
        btn(pokeLabel(a.type), () => app.animals.poke(id)),
        btn('◎ Watch', () => watchAnimal(id)),
        btn('🗑 Remove', () => removeAnimal(id), 'danger'),
      ),
      note('Drag it to carry it somewhere else. It decides for itself what to do next.'),
    ));
  }

  function animalsTab() {
    const s = S();
    activityEls.clear();
    const kids = [];
    for (const [type, sp] of Object.entries(SPECIES)) {
      const mine = s.animals.filter((a) => a.type === type);
      kids.push(section(sp.plural,
        slider(`Number of ${sp.plural.toLowerCase()}`, mine.length, { min: 0, max: sp.max, step: 1, onChange: (n) => {
          const cur = S().animals.filter((a) => a.type === type);
          if (n > cur.length) for (let i = cur.length; i < n; i++) addAnimal(type);
          else if (n < cur.length) {
            const drop = new Set(cur.slice(n).map((a) => a.id));
            S().animals = S().animals.filter((a) => !drop.has(a.id));
            if (drop.has(app.parseSel?.(app.selectedObj)?.id)) app.selectObject(null);
            done('animals');
          }
          render();
        } }),
        ...mine.map((a) => h('div', { class: 'animalrow' },
          h('div', {}, h('b', {}, animalName(a)), activitySpan(a.id)),
          h('div', { class: 'btns' },
            btn(pokeLabel(type), () => app.animals.poke(a.id)),
            btn('◎', () => watchAnimal(a.id)),
          ),
        )),
        note(FACTS[type]),
      ));
    }
    kids.push(section('Living with them',
      note('Tap a red panda and it rears up on its hind legs, its real threat display; tap a giant panda and it rolls over; tap a capybara and it barely reacts. In Place mode, drag one to carry it, or add more from the Objects tab.'),
      note('They follow the garden’s clock and season. Red pandas rest in the maple and curl up with their tail over their face when it’s cold; giant pandas go to the bamboo, sit up and eat.'),
      note('Capybaras swim in the ponds, graze the moss and rest in a huddle with their pups. In winter they soak in a yuzu bath, as capybaras do in Japanese zoos, and a red panda may nap on a resting capybara’s back.'),
    ));
    return kids;
  }

  // ---------- Sky ----------
  let hourSlider = null;
  function skyTab() {
    const s = S(), sk = s.sky;
    hourSlider = slider('Time of day', sk.hour, { min: 0, max: 23.99, step: 0.05, fmt: fmtHour,
      onInput: (v) => { sk.hour = v; }, onChange: () => live('sky') });
    const preset = (label, hr) => btn(label, () => { sk.hour = hr; hourSlider.set(hr); live('sky'); });
    return [
      section('Time',
        hourSlider,
        h('div', { class: 'btns' }, preset('🌅 Dawn', 6.5), preset('☀ Noon', 12.5), preset('🌇 Dusk', 18.9), preset('🌙 Night', 22.5)),
        toggle('Day/night cycle', sk.auto, (v) => { sk.auto = v; live('sky'); render(); }),
        sk.auto ? slider('Cycle speed', sk.speed, { min: 0.1, max: 5, step: 0.1, fmt: (v) => v.toFixed(1) + '×', onInput: (v) => { sk.speed = v; live('sky'); } }) : null,
      ),
      section('Season',
        seg([['spring', '🌸 Spring'], ['summer', '☘ Summer'], ['autumn', '🍁 Autumn'], ['winter', '❄ Winter']], s.season, (v) => { s.season = v; done('season'); }),
      ),
      section('Weather',
        seg([['clear', 'Clear'], ['rain', 'Rain'], ['snow', 'Snow']], s.weather, (v) => { s.weather = v; done('weather'); }),
        toggle('Petals, leaves & fireflies', s.ambience, (v) => { s.ambience = v; live('ambience'); }),
      ),
    ];
  }
  app.onHourTick = () => { if (tab === 'sky' && hourSlider) hourSlider.set(S().sky.hour); };

  // ---------- Settings ----------
  function settingsTab() {
    const st = S().settings;
    const sk = S().sky;
    return [
      section('Appearance',
        seg([['system', 'System'], ['light', 'Light'], ['dark', 'Dark'], ['garden', 'Garden']], st.theme, (v) => { st.theme = v; live('settings'); applyTheme(); }),
        note('“Garden” goes dark when night falls in the garden.'),
      ),
      section('Auto camera',
        note('The view drifts slowly around the garden: the tree, the pond, the koi, lanterns at night. Good as a calm background. Drag or scroll to take control back.'),
        h('div', { class: 'btns' },
          btn(app.director.active ? '■ Stop auto camera' : '▶ Start auto camera', () => { app.director.toggle(); render(); }, 'primary'),
          app.pip.supported ? btn(app.pip.active ? 'Close picture in picture' : '⧉ Picture in picture', () => togglePip()) : null,
        ),
        slider('Time on each view', st.drift.len, { min: 10, max: 45, step: 1, fmt: (v) => v + ' s', onInput: (v) => { st.drift.len = v; }, onChange: () => live('settings') }),
        toggle('Hide controls while drifting', st.drift.hideUI, (v) => { st.drift.hideUI = v; live('settings'); bumpIdle(); }),
        toggle('Let time pass (day/night cycle)', sk.auto, (v) => { sk.auto = v; live('sky'); }),
        app.pip.supported ? note('Picture in picture keeps the garden playing in a small floating window, with the camera drifting and the day passing, even when you switch tabs.') : note('Picture in picture isn’t available in this browser.'),
      ),
      section('Sound',
        toggle('Ambient sound', app.audio.enabled, async (v) => {
          st.sound = v;
          if (v) { await app.audio.enable(); app.audio.setVolume(st.volume); } else app.audio.disable();
          live('settings');
        }),
        slider('Volume', st.volume, { min: 0, max: 1, step: 0.05, fmt: (v) => Math.round(v * 100) + '%', onInput: (v) => { st.volume = v; app.audio.setVolume(v); }, onChange: () => live('settings') }),
        note('Water, wind, chimes, crickets at night, and rain. All of it is generated live.'),
        h('div', { class: 'opt' }, h('div', { class: 'lab' }, 'In a background tab'),
          seg([['keep', 'Keep playing'], ['pause', 'Pause']], st.bgSound || 'keep', (v) => { st.bgSound = v; live('settings'); })),
        note('Nothing is drawn while the tab is hidden. “Keep playing” runs only the sound, which is very light.'),
      ),
      graphicsSection(st),
      section('Save & share',
        note('Your garden saves itself on this device.'),
        h('div', { class: 'btns' },
          btn('🔗 Share link', async () => {
            const url = location.href.split('#')[0] + '#g=' + (await encodeShare(shareable(S())));
            try {
              if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: 'My zen garden', url });
              else { await navigator.clipboard.writeText(url); app.toast('Link copied'); }
            } catch { prompt('Copy this link:', url); }
          }, 'primary'),
          btn('⬇ Export', () => downloadJSON(shareable(S()), 'zen-garden.json')),
          btn('⬆ Import', async () => {
            try { const g = await pickJSONFile(); g.settings = S().settings; store.init(g, 'load'); render(); app.toast('Garden loaded'); }
            catch { app.toast('That file could not be read'); }
          }),
        ),
      ),
      section('App',
        h('div', { class: 'btns' },
          installEvt ? btn('📲 Install app', async () => { installEvt.prompt(); await installEvt.userChoice; installEvt = null; render(); }, 'primary') : null,
          btn('Show tips', () => { document.getElementById('hint').hidden = false; }),
          btn('Reset garden', () => {
            if (!confirm('Start over with the default garden?')) return;
            const d = defaultState(); d.settings = S().settings; store.init(d, 'load'); saveNow(S()); render();
          }, 'danger'),
        ),
        note('Works offline once loaded. Add it to your home screen for a full-screen garden.'),
      ),
    ];
  }

  // ---------- wiring ----------
  app.onSelectBranch = (path) => { selectedBranch = path; if (tab === 'tree') render(); };
  app.onSelectObject = () => { if (tab === 'objects' || tab === 'water') render(); };
  app.onModeChange = (m) => { if (m !== 'view') app.director.stop(); };
  app.ui = { mode, deleteSelected, rotateSelected, render, toggleDrift: () => app.director.toggle(), togglePip: () => togglePip() };

  // ---------- theme ----------
  const darkQuery = matchMedia('(prefers-color-scheme: dark)');
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  function applyTheme() {
    const t = S().settings.theme;
    const dark = t === 'dark' || (t === 'system' && darkQuery.matches) || (t === 'garden' && (app.env?.night || 0) > 0.5);
    const want = dark ? 'dark' : 'light';
    if (document.documentElement.dataset.theme !== want) {
      document.documentElement.dataset.theme = want;
      themeMeta.content = dark ? '#1f2427' : '#d9cfbd';
    }
  }
  app.applyTheme = applyTheme;
  darkQuery.addEventListener('change', applyTheme);
  applyTheme();

  // ---------- auto camera & picture in picture ----------
  const pauseB = document.getElementById('pause');
  pauseB.onclick = () => app.togglePause();
  app.onPause = (on) => {
    pauseB.classList.toggle('on', on);
    pauseB.setAttribute('aria-pressed', on);
    pauseB.title = on ? 'Play (Space)' : 'Pause (Space)';
    document.body.classList.toggle('paused', on);
    app.toast(on ? 'Paused: everything holds still while you edit' : 'Playing');
  };
  const driftB = document.getElementById('drift'), pipB = document.getElementById('pip');
  driftB.onclick = () => app.director.toggle();
  pipB.hidden = !app.pip.supported;
  pipB.onclick = () => togglePip();
  async function togglePip() {
    try { await app.pip.toggle(); }
    catch (e) { app.toast(app.pip.supported ? 'Picture in picture was blocked' : 'Picture in picture isn’t supported here'); console.warn(e); }
  }
  app.onDrift = (on, byUser) => {
    driftB.classList.toggle('on', on);
    driftB.setAttribute('aria-pressed', on);
    document.body.classList.toggle('drifting', on);
    if (on && app.mode !== 'view') mode('view');
    if (!on && byUser) app.toast('Auto camera off');
    if (on) bumpIdle();
    if (tab === 'settings') render();
  };
  app.onPip = (on) => { pipB.classList.toggle('on', on); if (tab === 'settings') render(); };

  // Fade the controls out after a few seconds without input while drifting.
  let idleTimer = 0;
  function bumpIdle() {
    document.body.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (app.director.active && S().settings.drift.hideUI && !panel.matches(':hover')) document.body.classList.add('idle');
    }, 3500);
  }
  for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(ev, bumpIdle, { passive: true });

  const undoB = document.getElementById('undo'), redoB = document.getElementById('redo');
  const syncHistory = () => { undoB.disabled = !store.canUndo(); redoB.disabled = !store.canRedo(); };
  undoB.onclick = () => store.undo();
  redoB.onclick = () => store.redo();
  document.getElementById('home').onclick = () => { app.director.stop(); app.home(); };
  store.subscribe((sections, source) => {
    syncHistory();
    if (source === 'undo' || source === 'load') {
      if (app.selectedObj != null && app.selectedObj !== 'tree' && !S().objects.some((o) => o.id === app.selectedObj)) app.selectObject(null);
      if (selectedBranch && !bonsai.byPath.has(selectedBranch)) { selectedBranch = null; }
      render();
    }
  });
  syncHistory();

  panel.querySelector('.handle').onclick = () => panel.classList.toggle('open');
  document.getElementById('hintok').onclick = () => { document.getElementById('hint').hidden = true; localStorage.setItem('zen-hint-seen', '1'); };
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (tab === 'settings') render(); });

  if (matchMedia('(max-width: 720px)').matches) panel.classList.remove('open');
  showTab('tree', true, false);
}
