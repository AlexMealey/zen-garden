# Zen Garden

A calm, low-poly 3D zen garden that runs in the browser and installs as a PWA (it works offline).

- **Bonsai**: leaf styles (cloud pads, maple, blossom, pine), seasonal or custom colours, growth sliders and pot options. In Shape mode, tap a branch to select it, drag to bend it, and prune or grow it from the panel.
- **Gravel**: rake freehand, smooth it flat, tap to rake ripples around rocks, or apply a pattern (lines, waves, ripples).
- **Objects**: rocks, lanterns, moss, azaleas, bamboo, maple, stepping stones, bridge and a water basin. Place, drag, rotate, resize and delete them.
- **Animals**: low-poly red pandas, giant pandas and capybara families. Set how many in the Animals tab, or place and carry them in Place mode. They follow the garden's clock and season (see below). Tap one in View mode: a red panda rears up on its hind legs, a giant panda rolls over, a capybara barely reacts.
- **Water**: a stream with a waterfall and a koi pond (tap the pond to feed the fish), plus lily pads and lotus flowers.
- **Sky**: a time-of-day slider and auto day/night cycle, four seasons, rain and snow, petals, leaves and fireflies.
- **Sound**: ambient water, wind, chimes, crickets and rain, all generated live with WebAudio.
- **Saving**: autosaves on the device, with share links (`#g=…`) and JSON export/import.

## The animals

Their behaviour is based on zoo fact sheets and field studies:

- **Giant panda** (about 1.5 m long, 75 cm at the shoulder): spends 10–14 hours a day eating bamboo, sitting up and holding the stalks in its paws, and sleeps most of the rest, with a lull after midnight. It walks slowly and pigeon-toed with its head swinging low, rests on its belly, side or back, and sometimes plays by somersaulting or rolling on its back.
- **Red panda** (about 60 cm plus a 40 cm ringed tail): busiest at dawn and dusk. It eats bamboo leaves, grooms after eating or waking, and rests in trees. When it's cold it curls up with its tail over its face; when it's warm it sprawls along a branch with its legs dangling. It climbs down head first, and when startled it rears up on its hind legs with its forelegs raised.

- **Capybara** (about 1.2 m long, 55 cm at the shoulder, no tail): the largest rodent, semi-aquatic, with partly webbed feet and the eyes, ears and nostrils set high on the head, so it can swim with only those above water. Families rest close together by the water in the morning, cool off in it through the hottest hours and graze in the late afternoon and evening, with short bouts at night. Pups follow the adults, swim with them and huddle against them to sleep. Birds perch on resting capybaras; here a red panda may nap on one's back. In winter they soak in a yuzu bath, as capybaras have at Izu Shaboten Zoo and other Japanese zoos since the 1980s.

Pandas head for placed bamboo clumps to eat, red pandas climb placed maples, and capybaras swim in the ponds and graze the moss mounds. Remove any of these and they forage and rest on the ground instead.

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
