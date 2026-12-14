// Single serialisable garden state with change events and undo/redo.

const UNDO_KEYS = ['tree', 'strokes', 'objects', 'animals', 'water', 'season', 'weather'];
const subs = new Set();
let S = null;
let undoStack = [], redoStack = [];
let lastSnap = '';

const snap = () => JSON.stringify(UNDO_KEYS.map((k) => S[k]));

function emit(sections, source) {
  for (const fn of subs) fn(sections, source);
}

export const store = {
  get s() { return S; },
  subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },

  /** Replace the whole state (load, reset, share link). Clears history. */
  init(state, source = 'load') {
    S = state;
    undoStack = []; redoStack = [];
    lastSnap = snap();
    emit(['tree', 'strokes', 'objects', 'animals', 'water', 'sky', 'season', 'weather', 'ambience', 'settings'], source);
  },

  /** Signal that sections were mutated in place. */
  changed(sections, source = 'code') {
    emit(Array.isArray(sections) ? sections : [sections], source);
  },

  /** Record an undo step if anything undoable changed since the last commit. */
  commit() {
    const cur = snap();
    if (cur === lastSnap) return;
    undoStack.push(lastSnap);
    if (undoStack.length > 60) undoStack.shift();
    redoStack = [];
    lastSnap = cur;
    emit(['history'], 'code');
  },

  canUndo: () => undoStack.length > 0,
  canRedo: () => redoStack.length > 0,
  undo() { if (undoStack.length) { redoStack.push(lastSnap); restore(undoStack.pop()); } },
  redo() { if (redoStack.length) { undoStack.push(lastSnap); restore(redoStack.pop()); } },
};

function restore(str) {
  lastSnap = str;
  const vals = JSON.parse(str);
  const changed = [];
  UNDO_KEYS.forEach((k, i) => {
    if (JSON.stringify(S[k]) !== JSON.stringify(vals[i])) { S[k] = vals[i]; changed.push(k); }
  });
  changed.push('history');
  emit(changed, 'undo');
}
