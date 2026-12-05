import * as THREE from 'three';
import { HALF, POND, CATALOG, inCourt, inPond } from './layout.js';
import { simplify, ripples, dentStroke } from './patterns.js';

const TAP_PX = 7;

export function setupInput(app) {
  const { canvas, camera, controls, store, gravel, bonsai, objects, water, koi } = app;
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const pointers = new Map();
  let gesture = null; // { kind, id, x0, y0, moved, ... }

  const setRay = (e) => {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
  };
  const groundPoint = () => ray.ray.intersectPlane(ground, new THREE.Vector3());

  function orbitMapping(toolOwnsLeft) {
    const { MOUSE, TOUCH } = THREE;
    if (app.mode === 'view') {
      controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
      controls.touches = { ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN };
    } else {
      controls.mouseButtons = { LEFT: toolOwnsLeft ? -1 : MOUSE.ROTATE, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.ROTATE };
      controls.touches = { ONE: toolOwnsLeft ? -1 : TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN };
    }
  }
  app.setMode = (mode) => {
    app.mode = mode;
    if (mode !== 'shape') { bonsai.select(null); app.onSelectBranch?.(null); }
    if (mode !== 'place') { app.armed = null; selectObject(null); }
    orbitMapping(false);
    canvas.style.cursor = mode === 'rake' ? 'crosshair' : 'default';
    app.onModeChange?.(mode);
  };

  function selectObject(id) {
    objects.select(id);
    app.selectedObj = id;
    app.onSelectObject?.(id);
  }
  app.selectObject = selectObject;

  // ---------- gesture start (capture phase on parent, so it runs before OrbitControls) ----------
  document.getElementById('app').addEventListener('pointerdown', (e) => {
    if (e.target !== canvas) return;
    pointers.set(e.pointerId, e);
    if (pointers.size > 1) {
      // second finger: abandon the tool gesture and let OrbitControls pinch/rotate
      if (gesture) cancelGesture();
      orbitMapping(false);
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) { orbitMapping(false); return; }
    setRay(e);
    gesture = { kind: 'tap', id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false };
    let owns = false;

    if (app.mode === 'rake') {
      const p = groundPoint();
      if (p && inCourt(p.x, p.z, 0.05) && !inPond(p.x, p.z)) {
        const rk = store.s.settings.rake;
        owns = true;
        if (rk.tool === 'ripple') gesture.kind = 'ripple';
        else {
          gesture.kind = 'stroke';
          gesture.stroke = rk.tool === 'smooth' ? { t: 's', w: rk.w * 100 * 1.2, pts: [[p.x, p.z]] } : { t: 'r', w: rk.w * 100, n: rk.n, pts: [[p.x, p.z]] };
          gravel.setLive(gesture.stroke);
        }
      }
    } else if (app.mode === 'shape') {
      const b = bonsai.pick(ray);
      if (b && b.userData.path !== '0') {
        owns = true;
        gesture.kind = 'bend';
        gesture.branch = b;
        bonsai.select(b);
        app.onSelectBranch?.(b.userData.path);
      } else if (b) {
        owns = true; gesture.kind = 'noop';
        bonsai.select(b); app.onSelectBranch?.(b.userData.path);
      }
    } else if (app.mode === 'place') {
      const id = objects.pick(ray);
      if (id != null) {
        owns = true;
        gesture.kind = 'move';
        gesture.objId = id;
        selectObject(id);
      } else if (bonsai.hitsTree(ray)) {
        owns = true;
        gesture.kind = 'moveTree';
        selectObject('tree');
      }
    }
    if (owns) { try { canvas.setPointerCapture(e.pointerId); } catch {} }
    orbitMapping(owns);
  }, { capture: true });

  canvas.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, e);
    if (!gesture || e.pointerId !== gesture.id) return;
    if (!gesture.moved && Math.hypot(e.clientX - gesture.x0, e.clientY - gesture.y0) > TAP_PX) gesture.moved = true;
    if (!gesture.moved) return;
    setRay(e);
    const g = gesture;
    if (g.kind === 'stroke') {
      const p = groundPoint();
      if (!p) return;
      p.x = THREE.MathUtils.clamp(p.x, -HALF, HALF); p.z = THREE.MathUtils.clamp(p.z, -HALF, HALF);
      const last = g.stroke.pts[g.stroke.pts.length - 1];
      if (Math.hypot(p.x - last[0], p.z - last[1]) > 0.06) {
        g.stroke.pts.push([p.x, p.z]);
        gravel.setLive(g.stroke);
      }
    } else if (g.kind === 'bend') {
      const p = bonsai.dragPoint(g.branch, ray, camera);
      if (p && bonsai.bendToward(g.branch, p)) { g.changed = true; app.shadowDirty = true; }
    } else if (g.kind === 'move' || g.kind === 'moveTree') {
      const p = groundPoint();
      if (!p) return;
      const s = store.s;
      const o = g.kind === 'move' ? s.objects.find((x) => x.id === g.objId) : s.tree;
      if (!o) return;
      const rad = g.kind === 'move' ? (CATALOG[o.type]?.radius || 0.4) * (o.s || 1) : 0.62;
      let x = THREE.MathUtils.clamp(p.x, -HALF + 0.3, HALF - 0.3), z = THREE.MathUtils.clamp(p.z, -HALF + 0.3, HALF - 0.3);
      if (o.type !== 'bridge' && inPond(x, z, rad * 0.4)) {
        const a = Math.atan2(z - POND.z, x - POND.x), d = POND.r + rad * 0.4 + 0.01;
        x = POND.x + Math.cos(a) * d; z = POND.z + Math.sin(a) * d;
      }
      o.x = Math.round(x * 100) / 100; o.z = Math.round(z * 100) / 100;
      if (g.kind === 'move') { objects.apply(s.objects); } else { bonsai.root.position.set(o.x, 0, o.z); }
      g.changed = true;
      app.shadowDirty = true;
    }
  });

  const endGesture = (e) => {
    pointers.delete(e.pointerId);
    if (!gesture || e.pointerId !== gesture.id) return;
    const g = gesture;
    gesture = null;
    const s = store.s;
    setRay(e);
    if (g.kind === 'stroke') {
      gravel.setLive(null);
      const pts = g.moved ? simplify(g.stroke.pts, 0.015) : g.stroke.pts;
      if (g.moved || g.stroke.t === 's') {
        const st = { ...g.stroke, w: Math.round(g.stroke.w), p: pts.flatMap(([x, z]) => [Math.round(x * 100), Math.round(z * 100)]) };
        delete st.pts;
        if (st.p.length === 2 && st.t === 'r') return orbitMapping(false);
        s.strokes.push(st);
        store.changed('strokes', 'input');
        store.commit();
      }
    } else if (g.kind === 'ripple' && !g.moved) {
      const p = groundPoint();
      if (p) {
        const rk = s.settings.rake;
        // centre on an object if one was tapped
        let cx = p.x, cz = p.z, r0 = 0.12;
        const id = objects.pick(ray);
        const o = id != null && s.objects.find((x) => x.id === id);
        if (o) { cx = o.x; cz = o.z; r0 = (CATALOG[o.type]?.radius || 0.4) * (o.s || 1) + 0.05; }
        else if (bonsai.hitsTree(ray)) { cx = s.tree.x; cz = s.tree.z; r0 = 0.7; }
        s.strokes.push(...ripples(cx, cz, r0, Math.min(rk.w, 0.6), rk.n, rk.rings));
        store.changed('strokes', 'input');
        store.commit();
      }
    } else if (g.kind === 'bend') {
      if (g.changed) { store.changed('tree', 'bend'); store.commit(); }
    } else if (g.kind === 'move' || g.kind === 'moveTree') {
      if (g.changed) {
        const o = g.kind === 'move' ? s.objects.find((x) => x.id === g.objId) : s.tree;
        const rad = g.kind === 'move' ? (CATALOG[o.type]?.radius || 0.4) * (o.s || 1) : 0.66;
        if (o.type !== 'stone' && o.type !== 'bridge') s.strokes.push(dentStroke(o.x, o.z, rad));
        store.changed(g.kind === 'move' ? ['objects', 'strokes'] : ['tree', 'strokes'], 'input');
        store.commit();
        objects.updateRing();
        if (g.kind === 'moveTree') objects.ring.position.set(o.x, 0.03, o.z);
      }
    } else if (g.kind === 'tap' && !g.moved) {
      onTap(e);
    }
    orbitMapping(false);
  };
  canvas.addEventListener('pointerup', endGesture);
  canvas.addEventListener('pointercancel', (e) => { pointers.delete(e.pointerId); if (gesture && e.pointerId === gesture.id) cancelGesture(); });

  function cancelGesture() {
    const g = gesture;
    gesture = null;
    if (!g) return;
    if (g.kind === 'stroke') gravel.setLive(null);
    if (g.changed) {
      // keep what was done so far (state was already updated live)
      store.changed(g.kind === 'move' ? ['objects'] : ['tree'], 'input');
      store.commit();
    }
  }

  function onTap(e) {
    setRay(e);
    const s = store.s;
    if (app.mode === 'shape') {
      bonsai.select(null); app.onSelectBranch?.(null);
      return;
    }
    if (app.mode === 'place') {
      if (app.armed) {
        const p = groundPoint();
        if (!p || !inCourt(p.x, p.z, 0.3)) return;
        const rad = CATALOG[app.armed].radius;
        if (app.armed !== 'bridge' && inPond(p.x, p.z, rad * 0.4)) { app.toast('That spot is in the pond'); return; }
        const o = { id: s.nextId++, type: app.armed, x: Math.round(p.x * 100) / 100, z: Math.round(p.z * 100) / 100, r: Math.round(Math.random() * 628) / 100, s: 1, v: 1 + Math.floor(Math.random() * 20) };
        s.objects.push(o);
        if (o.type !== 'stone' && o.type !== 'bridge') s.strokes.push(dentStroke(o.x, o.z, rad));
        store.changed(['objects', 'strokes'], 'input');
        store.commit();
        selectObject(o.id);
      } else selectObject(null);
      return;
    }
    // View mode: feed the koi
    const hit = water.hit(ray);
    if (hit) {
      koi.feed(hit.point.x, hit.point.z, water.surfaceY());
      water.addRipple(hit.point.x, hit.point.z, 0.3); // gentle plop; strong ripples hide the koi
    }
  }

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('input, textarea, select')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? store.redo() : store.undo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); store.redo(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (k === ' ' && !e.target.closest?.('button')) { e.preventDefault(); app.togglePause(); }
    else if (k === 'escape' && app.director?.active) app.director.stop(true);
    else if (k === 'c') app.ui?.toggleDrift();
    else if (k === 'v') app.ui?.mode('view');
    else if (k === 'r' && app.mode !== 'place') app.ui?.mode('rake');
    else if (k === 'b') app.ui?.mode('shape');
    else if (k === 'p') app.ui?.mode('place');
    else if (app.mode === 'place' && app.selectedObj != null && app.selectedObj !== 'tree') {
      if (k === 'delete' || k === 'backspace') app.ui?.deleteSelected();
      else if (k === 'r' || k === 'q' || k === 'e') app.ui?.rotateSelected(k === 'q' ? -0.3927 : 0.3927);
    }
  });

  // Mouse wheel over a selected object (with Shift) rotates it
  canvas.addEventListener('wheel', (e) => {
    if (app.mode === 'place' && e.shiftKey && app.selectedObj != null && app.selectedObj !== 'tree') {
      e.preventDefault(); e.stopImmediatePropagation();
      app.ui?.rotateSelected(Math.sign(e.deltaY || e.deltaX) * 0.2);
    }
  }, { capture: true, passive: false });

  orbitMapping(false);
}
