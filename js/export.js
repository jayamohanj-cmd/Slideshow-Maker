// MP4 export: draws every frame (not a screen recording) and muxes it with the soundtrack.
// Mediabunny (MPL-2.0) does the encoding with the browser's WebCodecs.
import { Output, Mp4OutputFormat, StreamTarget, BufferTarget, CanvasSource, AudioBufferSource,
         canEncodeAudio, getFirstEncodableVideoCodec } from "../vendor/mediabunny.min.mjs";
import { renderFrame } from "./render.js";
import { photosNeeded } from "./planner.js";

export const FPS = 30;

export async function canExport() {
  if (!("VideoEncoder" in window)) return { ok: false, why: "This browser can't make video files. Use Chrome or Edge." };
  const v = await getFirstEncodableVideoCodec(["avc"], { width: 1920, height: 1080 });
  if (!v) return { ok: false, why: "This browser can't encode H.264 video. Use Chrome or Edge." };
  const a = await canEncodeAudio("aac");
  return { ok: true, audio: a ? "aac" : null };
}

/**
 * app: { plan, mix, style, photos, store, look }
 * opts: { width, height, fileName, onProgress(frac, etaSec), signal }
 */
export async function exportMp4(app, opts) {
  const { width = 1920, height = 1080, fileName = "slideshow.mp4", onProgress, signal } = opts;
  const support = await canExport();
  if (!support.ok) throw new Error(support.why);

  // stream straight to disk when the browser allows it (big files never sit in memory)
  let target, writable = null;
  if (window.showSaveFilePicker) {
    const fh = await window.showSaveFilePicker({ suggestedName: fileName,
      types: [{ description: "MP4 video", accept: { "video/mp4": [".mp4"] } }] });
    writable = await fh.createWritable();
    target = new StreamTarget(writable, { chunked: true });
  } else {
    target = new BufferTarget();
  }

  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.imageSmoothingQuality = "high";

  const output = new Output({ format: new Mp4OutputFormat({ fastStart: writable ? false : "in-memory" }), target });
  const video = new CanvasSource(canvas, { codec: "avc", bitrate: 8_000_000, keyFrameInterval: 2 });
  output.addVideoTrack(video, { frameRate: FPS });
  let audio = null;
  if (support.audio) { audio = new AudioBufferSource({ codec: "aac", bitrate: 192_000 }); output.addAudioTrack(audio); }
  await output.start();

  const { plan, mix, photos, store, look, style } = app;
  const n = Math.round(mix.duration * FPS);
  const t0 = performance.now();
  try {
    if (audio) await audio.add(mix.buffer);
    for (let f = 0; f < n; f++) {
      if (signal?.aborted) throw new DOMException("Export cancelled", "AbortError");
      const t = f / FPS;
      await store.ensure(photosNeeded(plan, t, 0).map(i => photos[i]));
      if (f % 15 === 0) store.prefetch(photosNeeded(plan, t, 4).map(i => photos[i]));
      renderFrame(ctx, t, plan, look, style);
      await video.add(t, 1 / FPS);
      if (f % 10 === 0 && onProgress) {
        const el = (performance.now() - t0) / 1000, frac = (f + 1) / n;
        onProgress(frac, el / frac - el);
      }
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    if (writable) await writable.abort?.().catch(() => {});
    throw e;
  }
  onProgress?.(1, 0);
  if (!writable) {                                   // fallback: download from memory
    const blob = new Blob([target.buffer], { type: "video/mp4" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: fileName });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  }
  return { seconds: (performance.now() - t0) / 1000, audio: !!audio };
}
