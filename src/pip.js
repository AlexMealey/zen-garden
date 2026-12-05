// Picture-in-picture: the 3D view is copied into a 16:9 canvas each frame, streamed into a
// <video>, and that video is popped out. While the tab is hidden, requestAnimationFrame stops,
// so a tiny worker keeps ticking the render loop.
import { fmtHour } from './util.js';

const W = 960, H = 540, FPS = 30;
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
  }

  async open() {
    if (!this.supported) throw new Error('unsupported');
    if (this.active) return;
    const app = this.app, s = app.store.s;
    this.capture(true);
    if (!this.stream) this.stream = this.canvas.captureStream(FPS);
    this.video.srcObject = this.stream;
    await this.video.play();
    await this.video.requestPictureInPicture();
    this.active = true;

    // Make it feel like a film: drifting camera and the day passing.
    this.restoreAuto = s.sky.auto;
    if (!s.sky.auto) { s.sky.auto = true; app.store.changed('sky', 'pip'); }
    app.director.start();

    // Keep rendering while the tab is in the background.
    const src = `let id; onmessage = (e) => { clearInterval(id); if (e.data) id = setInterval(() => postMessage(0), e.data); };`;
    this.worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    this.worker.onmessage = () => { if (document.hidden) app.tick(); };
    this.worker.postMessage(Math.round(1000 / FPS));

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
    this.worker?.terminate();
    this.worker = null;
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
    const sw = src.width, sh = src.height;
    const scale = Math.max(W / sw, H / sh);
    const cw = W / scale, ch = H / scale;
    this.ctx.drawImage(src, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, W, H);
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
