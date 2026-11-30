// Live player: draws frames on the music's own clock, so pictures never drift from the beat.
import { audioContext } from "./audio.js";
import { renderFrame } from "./render.js";
import { photosNeeded } from "./planner.js";

export class Player {
  /** app: { plan, mix, style, photos, store, look } (read fresh every frame) */
  constructor(canvas, app, onTime) {
    this.canvas = canvas; this.ctx = canvas.getContext("2d");
    this.app = app; this.onTime = onTime;
    this.playing = false; this.loop = false; this.pos = 0;
    this.src = null; this.raf = 0; this.wake = null;
  }
  get duration() { return this.app.mix?.duration || 0; }
  time() {
    if (!this.playing) return this.pos;
    const ac = audioContext();
    let t = ac.currentTime - this.startedAt - (ac.outputLatency || 0);
    if (this.loop) t = ((t % this.duration) + this.duration) % this.duration;
    return Math.max(0, t);
  }
  async play(from = this.pos) {
    if (!this.app.mix) return;
    const ac = audioContext();
    if (ac.state !== "running") await ac.resume();
    this.stopSource();
    if (from >= this.duration - 0.05) from = 0;
    const src = ac.createBufferSource();
    src.buffer = this.app.mix.buffer; src.loop = this.loop;
    src.connect(ac.destination);
    src.onended = () => { if (this.src === src && !this.loop) { this.playing = false; this.pos = 0; this.draw(); this.onTime?.(0, false); } };
    this.startedAt = ac.currentTime + 0.05 - from;
    src.start(ac.currentTime + 0.05, from);
    this.src = src; this.playing = true;
    await this.app.store.ensure(photosNeeded(this.app.plan, from, 1).map(i => this.app.photos[i]).filter(Boolean)).catch(() => {});
    this.tick();
  }
  pause() { this.pos = this.time(); this.playing = false; this.stopSource(); cancelAnimationFrame(this.raf); this.draw(); this.onTime?.(this.pos, false); }
  seek(t) { const was = this.playing; this.pos = Math.max(0, Math.min(t, this.duration)); if (was) this.play(this.pos); else this.draw(); this.onTime?.(this.pos, this.playing); }
  stopSource() { if (this.src) { try { this.src.stop(); } catch {} this.src.disconnect(); this.src = null; } }
  tick = () => {
    if (!this.playing) return;
    const t = this.time();
    const { plan, photos, store } = this.app;
    if (plan) store.prefetch(photosNeeded(plan, t, 5).map(i => photos[i]).filter(Boolean));
    this.draw(t);
    this.onTime?.(t, true);
    this.raf = requestAnimationFrame(this.tick);
  };
  draw(t = this.time()) { renderFrame(this.ctx, t, this.app.plan, this.app.look, this.app.style); }

  /** Full-screen loop for campus screens: Esc (or leaving full screen) stops it. */
  async fullscreenLoop(stage) {
    this.loop = true;
    try { await stage.requestFullscreen(); } catch {}
    try { this.wake = await navigator.wakeLock?.request("screen"); } catch {}
    const onExit = () => {
      if (document.fullscreenElement) return;
      document.removeEventListener("fullscreenchange", onExit);
      this.loop = false; this.pause();
      try { this.wake?.release(); } catch {} this.wake = null;
    };
    document.addEventListener("fullscreenchange", onExit);
    await this.play(0);
  }
}
