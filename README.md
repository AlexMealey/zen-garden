# Zen Garden

A calm, low-poly 3D zen garden that runs in the browser and installs as a PWA (it works offline).

- **Bonsai**: leaf styles (cloud pads, maple, blossom, pine), seasonal or custom colours, growth sliders and pot options. In Shape mode, tap a branch to select it, drag to bend it, and prune or grow it from the panel.
- **Gravel**: rake freehand, smooth it flat, tap to rake ripples around rocks, or apply a pattern (lines, waves, ripples).
- **Objects**: rocks, lanterns, moss, azaleas, bamboo, maple, stepping stones, bridge and a water basin. Place, drag, rotate, resize and delete them.
- **Water**: a stream with a waterfall and a koi pond (tap the pond to feed the fish), plus lily pads and lotus flowers.
- **Sky**: a time-of-day slider and auto day/night cycle, four seasons, rain and snow, petals, leaves and fireflies.
- **Sound**: ambient water, wind, chimes, crickets and rain, all generated live with WebAudio.
- **Saving**: autosaves on the device, with share links (`#g=…`) and JSON export/import.

## Run

There is no build step. Serve the folder with any static server:

```bash
python3 -m http.server 8080
```

Then open http://localhost:8080.

## Notes

- Three.js r170 is vendored in `vendor/`, so the app needs no CDN.
- After changing app files, bump `CACHE` in `sw.js` so installed copies update.
- Shortcuts: V / G / B / P switch modes. W A S D move the camera, Q / E turn it, R / F raise and lower it (hold Shift to go faster). Ctrl+Z / Ctrl+Shift+Z undo and redo. In Place mode, Z / X rotate and Delete removes the selected object.
