// audio.js - procedural ambient sound engine for the zen garden.
// Everything is synthesised live with WebAudio: no imports, no sample files.
// The AudioContext is created lazily in enable(), since browsers only allow
// audio to start after a user gesture.

const MASTER_VOLUME = 0.6;   // default master level
const FADE_IN_TC = 0.5;      // time constant: ~95% of the way in after ~1.5 s
const FADE_OUT_TC = 0.27;    // time constant: ~5% left after ~0.8 s
const LAYER_TC = 0.4;        // time constant for continuous env-driven gains
const NOISE_SECONDS = 4;     // length of the looping noise buffers
// Pentatonic set for the wind chimes: D5 E5 G5 A5 B5 D6
const PENTATONIC = [587.33, 659.26, 783.99, 880.0, 987.77, 1174.66];

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);

// Builds one looping white-noise buffer and one brown-noise buffer
// (a leaky integrator over white noise, normalised).
function makeNoiseBuffers(ctx) {
  const sr = ctx.sampleRate;
  const len = NOISE_SECONDS * sr;
  const white = ctx.createBuffer(1, len, sr);
  const brown = ctx.createBuffer(1, len, sr);
  const w = white.getChannelData(0);
  const b = brown.getChannelData(0);

  let last = 0;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const x = Math.random() * 2 - 1;
    w[i] = x;
    last = (last + 0.02 * x) / 1.02; // leaky integrator
    b[i] = last;
    peak = Math.max(peak, Math.abs(last));
  }
  const norm = peak > 0 ? 0.8 / peak : 1;
  for (let i = 0; i < len; i++) b[i] *= norm;

  // Taper both ends to zero so the loop seam does not click.
  const taper = Math.floor(0.03 * sr);
  for (let i = 0; i < taper; i++) {
    const g = i / taper;
    const j = len - 1 - i;
    b[i] *= g; b[j] *= g;
    w[i] *= g; w[j] *= g;
  }
  return { white, brown };
}

export class Ambience {
  constructor() {
    // No AudioContext here: it is created in enable() after a user gesture.
    this.ctx = null;
    this.master = null;
    this._enabled = false;
    this._volume = MASTER_VOLUME;
    this._fadeOutTimer = null;
    // Accumulated timers, driven from update() so they pause with the frame loop.
    this._timers = {
      trickle: 0,
      chime: rand(5, 14),
      cricket: rand(0.7, 1.6),
    };
    this._voice = 0; // which cricket voice chirps next
  }

  get enabled() {
    return this._enabled;
  }

  async enable() {
    if (!this.ctx) {
      const Ctor = typeof window !== 'undefined'
        && (window.AudioContext || window.webkitAudioContext);
      if (!Ctor) return; // no WebAudio: silently do nothing
      try {
        this.ctx = new Ctor();
        this._build();
      } catch {
        this.ctx = null;
        return;
      }
    }

    clearTimeout(this._fadeOutTimer);
    this._fadeOutTimer = null;
    this._bgPaused = false;
    this._enabled = true;

    try {
      if (this.ctx.state !== 'running') await this.ctx.resume();
    } catch {
      this._enabled = false;
      return;
    }
    if (!this._enabled) return; // disable() was called while resuming

    // Fade the master in from wherever it currently sits.
    const now = this.ctx.currentTime;
    const g = this.master.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.setTargetAtTime(this._volume, now, FADE_IN_TC);
  }

  disable() {
    if (!this._enabled || !this.ctx) return;
    this._enabled = false;

    // Fade out, then suspend the context once the fade has finished.
    const now = this.ctx.currentTime;
    const g = this.master.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.setTargetAtTime(0, now, FADE_OUT_TC);

    clearTimeout(this._fadeOutTimer);
    this._fadeOutTimer = setTimeout(() => {
      this._fadeOutTimer = null;
      if (!this._enabled && this.ctx) this.ctx.suspend().catch(() => {});
    }, 800);
  }

  /** Background tab with "pause" chosen: fade out and suspend, without changing `enabled`. */
  pauseBackground() {
    if (!this._enabled || !this.ctx || this._bgPaused) return;
    this._bgPaused = true;
    const now = this.ctx.currentTime, g = this.master.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.setTargetAtTime(0, now, FADE_OUT_TC);
    clearTimeout(this._fadeOutTimer);
    this._fadeOutTimer = setTimeout(() => {
      this._fadeOutTimer = null;
      if (this._bgPaused && this.ctx) this.ctx.suspend().catch(() => {});
    }, 800);
  }

  /** Back in the foreground: resume and fade in again (only if sound is on). */
  async resumeBackground() {
    if (!this._bgPaused) return;
    this._bgPaused = false;
    clearTimeout(this._fadeOutTimer);
    this._fadeOutTimer = null;
    if (!this._enabled || !this.ctx) return;
    try { if (this.ctx.state !== 'running') await this.ctx.resume(); } catch { return; }
    if (this._bgPaused || !this._enabled) return;
    const now = this.ctx.currentTime, g = this.master.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.setTargetAtTime(this._volume, now, FADE_IN_TC);
  }

  setVolume(v) {
    this._volume = clamp(num(v, MASTER_VOLUME), 0, 1);
    if (!this._enabled || !this.master) return;
    this.master.gain.setTargetAtTime(this._volume, this.ctx.currentTime, LAYER_TC);
  }

  // Called every animation frame. env = { night, rain, wind, flow }.
  update(dt, env = {}) {
    if (!this._enabled || !this.ctx) return;

    // Clamp dt so a long gap (e.g. returning from a hidden tab) cannot fire a burst of events.
    const step = clamp(num(dt, 0), 0, 0.25);
    const night = clamp(num(env.night, 0), 0, 1);
    const rain = clamp(num(env.rain, 0), 0, 1);
    const wind = clamp(num(env.wind, 0.5), 0, 1);
    const flow = clamp(num(env.flow, 0), 0, 2);

    const now = this.ctx.currentTime;
    const ramp = (param, target, tc = LAYER_TC) => param.setTargetAtTime(target, now, tc);

    // Continuous layers.
    ramp(this.water.gain, 0.35 * flow);      // 1.0 flow -> 0.35
    ramp(this.rain.gain, rain * 0.4);
    ramp(this.wind.gain, 0.35 * wind);       // base level; LFO adds +/- depth
    ramp(this.windDepth.gain, 0.12 * wind);  // depth < base, so the gain stays positive

    // Bubbles: re-target a random small gain every 80-150 ms. A short time
    // constant is used here so each burst is audible rather than averaged out.
    this._timers.trickle -= step;
    if (this._timers.trickle <= 0) {
      this._timers.trickle = rand(0.08, 0.15);
      ramp(this.trickle.gain, flow * rand(0, 0.12), 0.03);
    }

    // Wind chimes: every 5-14 s, scaled by wind.
    this._timers.chime -= step;
    if (this._timers.chime <= 0) {
      this._timers.chime = rand(5, 14);
      if (wind > 0.05) this._playChime(now, wind);
    }

    // Crickets: every 0.7-1.6 s, only at night.
    this._timers.cricket -= step;
    if (this._timers.cricket <= 0) {
      this._timers.cricket = rand(0.7, 1.6);
      if (night > 0.3) this._playCricketChirp(now + 0.02, night);
    }
  }

  // ---- internal ----------------------------------------------------------

  // Creates the whole graph once. Every layer ends up in this.master.
  _build() {
    const ctx = this.ctx;
    const { white, brown } = makeNoiseBuffers(ctx);

    // Master chain: layers -> master -> gentle compressor -> destination.
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20;
    comp.knee.value = 12;
    comp.ratio.value = 2;
    comp.attack.value = 0.02;
    comp.release.value = 0.3;
    this.master.connect(comp).connect(ctx.destination);

    const master = this.master;
    const source = (buffer) => {
      const s = ctx.createBufferSource();
      s.buffer = buffer;
      s.loop = true;
      s.start();
      return s;
    };
    const filter = (type, freq, q) => {
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      return f;
    };
    const gain = (v = 0) => {
      const g = ctx.createGain();
      g.gain.value = v;
      return g;
    };

    // Water stream: brown noise through a 500 Hz bandpass.
    this.water = gain();
    source(brown).connect(filter('bandpass', 500, 0.7)).connect(this.water).connect(master);

    // Trickle / bubbles: white noise through a high-Q 2500 Hz bandpass.
    this.trickle = gain();
    source(white).connect(filter('bandpass', 2500, 3)).connect(this.trickle).connect(master);

    // Wind: white noise through a 350 Hz bandpass, with a slow LFO on the gain.
    this.wind = gain();
    source(white).connect(filter('bandpass', 350, 0.8)).connect(this.wind).connect(master);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    this.windDepth = gain();
    lfo.connect(this.windDepth).connect(this.wind.gain);
    lfo.start();

    // Rain: white noise, highpass 1200 Hz then lowpass 6000 Hz.
    this.rain = gain();
    source(white)
      .connect(filter('highpass', 1200, 0.707))
      .connect(filter('lowpass', 6000, 0.707))
      .connect(this.rain)
      .connect(master);

    // Crickets: two sine voices at ~4300 Hz, each with a fixed slight detune.
    // Their gain is 0 except during scheduled chirp pulses.
    this.crickets = [0, 1].map(() => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = 4300;
      osc.detune.value = rand(-20, 20);
      const amp = gain(0);
      osc.connect(amp).connect(master);
      osc.start();
      return { osc, amp };
    });
  }

  // One chime: 2-5 random pentatonic notes spaced 120-400 ms apart.
  _playChime(t, wind) {
    const count = 2 + Math.floor(Math.random() * 4);
    const level = 0.06 * wind; // kept soft
    let start = t + 0.05;
    for (let n = 0; n < count; n++) {
      const freq = PENTATONIC[Math.floor(Math.random() * PENTATONIC.length)];
      this._playBell(start, freq, level, rand(2.5, 4));
      start += rand(0.12, 0.4);
    }
  }

  // A single bell note: sine plus quieter inharmonic partials, then cleaned up.
  _playBell(t, freq, level, decay) {
    const ctx = this.ctx;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level, t + 0.005); // 5 ms attack
    env.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    env.connect(this.master);

    const partials = [[1, 1], [2.76, 0.25], [5.4, 0.08]]; // [ratio, relative level]
    const oscs = partials.map(([ratio, relLevel]) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq * ratio;
      const g = ctx.createGain();
      g.gain.value = relLevel;
      osc.connect(g).connect(env);
      osc.start(t);
      osc.stop(t + decay + 0.05);
      return osc;
    });

    // All partials stop together; release the nodes when the fundamental ends.
    oscs[0].onended = () => {
      env.disconnect();
      oscs.forEach((o) => o.disconnect());
    };
  }

  // One chirp: 3-4 short ~25 ms pulses, 50 ms apart, on alternating voices.
  _playCricketChirp(t, night) {
    const voice = this.crickets[this._voice];
    this._voice = 1 - this._voice;
    const pulses = 3 + Math.floor(Math.random() * 2);
    const level = 0.025 * night; // quiet
    const g = voice.amp.gain;
    for (let k = 0; k < pulses; k++) {
      const on = t + k * 0.05;
      g.setValueAtTime(0, on);
      g.linearRampToValueAtTime(level, on + 0.002);
      g.linearRampToValueAtTime(0, on + 0.025);
    }
  }
}
