// Picture-in-picture: the 3D view is copied into a 16:9 canvas each frame, streamed into a
// <video>, and that video is popped out. While the tab is hidden, requestAnimationFrame stops,
// so a tiny worker keeps ticking the render loop. While the tab is hidden the scene is rendered
// straight at the stream size (see main.js resize), instead of full window size and then shrunk.
import { fmtHour } from './util.js';
import { makeTicker } from './ticker.js';

const W = 960, H = 540, FPS = 24; // the drifting camera is slow; 24 fps is smooth and cheaper than 30
const SEASON_NAME = { spring: 'Spring', summer: 'Summer', autumn: 'Autumn', winter: 'Winter' };

export class PiP {
  constructor(app) {
    this.app = app;
    this.supported = !!(document.pictureInPictureEnabled && HTMLCanvasElement.prototype.captureStream && HTMLVideoElement.prototype.requestPictureInPicture);
    this.active = false;
    this.canvas = document.createElement('canvas');
    this.canvas.width = W; this.canvas.height = H;
    this.ctx = this.canvas.getContext('2d');
    this.video = document.createElement('video');
    Object.assign(this.video, { muted: true, playsInline: true, autoplay: true });
    this.video.setAttribute('aria-hidden', 'true');
    this.video.style.cssText = 'position:fixed;width:2px;height:2px;opacity:0;pointer-events:none;bottom:0;left:0';
    document.body.append(this.video);
    this.video.addEventListener('leavepictureinpicture', () => this.closed());
    this.video.addEventListener('pause', () => { if (this.active) app.paused = true; });
    this.video.addEventListener('play', () => { app.paused = false; });
    this.metaTimer = 0;
    this.streamSize = { w: W, h: H };
    // Keep rendering while the tab is in the background (rAF stops there).
    this.ticker = makeTicker(() => { if (this.active && document.hidden) app.tick(); });
  }

  /** Match the stream to the floating window's size (in device pixels), capped at 960x540, 16:9. */
  sizeFromWindow() {
    const win = this.win;
    if (!win || !win.width) return;
    const w = Math.max(320, Math.min(W, Math.round(win.width * (window.devicePixelRatio || 1))));
    const h = Math.round((w * 9) / 16);
    if (w === this.streamSize.w && h === this.streamSize.h) return;
    this.streamSize = { w, h };
    this.canvas.width = w; this.canvas.height = h;
    this.app.onPipResize?.();
  }

  async open() {
    if (!this.supported) throw new Error('unsupported');
    if (this.active) return;
    const app = this.app, s = app.store.s;
    this.capture(true);
    if (!this.stream) this.stream = this.canvas.captureStream(FPS);
    this.video.srcObject = this.stream;
    await this.video.play();
    this.win = await this.video.requestPictureInPicture();
    this.win?.addEventListener?.('resize', () => this.sizeFromWindow());
    this.active = true;
    this.sizeFromWindow();
    app.updatePower?.();

    // Make it feel like a film: drifting camera and the day passing.
    this.restoreAuto = s.sky.auto;
    if (!s.sky.auto) { s.sky.auto = true; app.store.changed('sky', 'pip'); }
    app.director.start();

    this.ticker.start(1000 / FPS);

    if ('mediaSession' in navigator) {
      navigator.mediaSession.setActionHandler('nexttrack', () => app.director.next());
      navigator.mediaSession.setActionHandler('play', () => this.video.play());
      navigator.mediaSession.setActionHandler('pause', () => this.video.pause());
      this.updateMeta();
    }
    app.onPip?.(true);
  }

  async close() {
    if (document.pictureInPictureElement) await document.exitPictureInPicture().catch(() => {});
    this.closed();
  }

  closed() {
    if (!this.active) return;
    this.active = false;
    this.app.paused = false;
    this.ticker.stop();
    this.win = null;
    this.app.updatePower?.();
    this.video.pause();
    const s = this.app.store.s;
    if (!this.restoreAuto && s.sky.auto) { s.sky.auto = false; this.app.store.changed('sky', 'pip'); }
    if ('mediaSession' in navigator) for (const a of ['nexttrack', 'play', 'pause']) navigator.mediaSession.setActionHandler(a, null);
    this.app.onPip?.(false);
  }

  toggle() { return this.active ? this.close() : this.open(); }

  /** Copy the freshly rendered frame into the 16:9 stream canvas (cover-cropped). */
  capture(force = false, dt = 0) {
    if (!this.active && !force) return;
    const src = this.app.renderer.domElement;
    const sw = src.width, sh = src.height, { w: W2, h: H2 } = this.streamSize;
    const scale = Math.max(W2 / sw, H2 / sh); // cover-crop (1:1 when rendered at stream size)
    const cw = W2 / scale, ch = H2 / scale;
    this.ctx.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, W2, H2);
    this.metaTimer += dt;
    if (this.metaTimer > 5) { this.metaTimer = 0; this.updateMeta(); }
  }

  updateMeta() {
    if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
    const s = this.app.store.s;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: 'Zen Garden',
      artist: `${SEASON_NAME[s.season]} · ${fmtHour(s.sky.hour)}`,
      artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
  }
}
