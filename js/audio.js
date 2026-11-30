// Songs: decode, analyse beats (in a worker), and join into one mixed soundtrack.
import { gridBeats } from "./beats.js";

export const SR = 44100;
export const XFADE = 1.0;            // seconds of crossfade between songs
let _ctx = null;
export function audioContext() {
  if (!_ctx) _ctx = new AudioContext({ sampleRate: SR, latencyHint: "playback" });
  return _ctx;
}

const AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|oga|flac|opus|webm)$/i;
export const isAudioFile = f => AUDIO_EXT.test(f.name) || (f.type || "").startsWith("audio/");

let _worker = null, _jobs = new Map(), _jobId = 0;
function worker() {
  if (!_worker) {
    _worker = new Worker(new URL("./beats-worker.js", import.meta.url), { type: "module" });
    _worker.onmessage = e => { const j = _jobs.get(e.data.id); _jobs.delete(e.data.id); e.data.error ? j.reject(new Error(e.data.error)) : j.resolve(e.data.result); };
  }
  return _worker;
}
function analyseInWorker(mono, sr) {
  return new Promise((resolve, reject) => {
    const id = ++_jobId; _jobs.set(id, { resolve, reject });
    worker().postMessage({ id, mono, sr }, [mono.buffer]);
  });
}

/** Decode one file into a song record with beats, trims, loudness and waveform peaks. */
export async function loadSong(file) {
  const ac = audioContext();
  const buffer = await ac.decodeAudioData(await file.arrayBuffer());
  const mono = toMono(buffer);
  const { lead, tail } = silenceTrim(mono, buffer.sampleRate);
  const { rms, peak } = loudness(mono, lead, tail);
  const peaks = waveformPeaks(mono, 800);
  const analysis = await analyseInWorker(mono, buffer.sampleRate);   // transfers (empties) mono
  return {
    id: crypto.randomUUID(), file, name: file.name.replace(/\.[^.]+$/, ""),
    buffer, lead, tail, gain: Math.min(0.13 / (rms || 1e-6), 0.97 / (peak || 1e-6)),
    peaks, analysis, manual: null, nudge: 0,
  };
}

/** Beat times (song time, seconds) after any tap-tempo override and nudge. */
export function songBeats(song) {
  const dur = song.buffer.duration;
  if (song.manual) {
    const p = 60 / song.manual.bpm;
    const beats = gridBeats(song.manual.bpm, song.manual.offset + song.nudge, dur);
    // keep bars counting from the tapped phase
    const first = Math.round((beats[0] - song.manual.offset - song.nudge) / p);
    return { beats, bpm: song.manual.bpm, barPhase: ((-first) % 4 + 4) % 4, energy: beats.map(t => energyAt(song, t)) };
  }
  const a = song.analysis;
  return { beats: a.beats.map(t => t + song.nudge), bpm: a.bpm, barPhase: a.downbeatPhase, energy: a.energy };
}
function energyAt(song, t) {
  const a = song.analysis; if (!a.beats.length) return 0.5;
  let lo = 0, hi = a.beats.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a.beats[m] <= t) lo = m; else hi = m - 1; }
  return a.energy[lo] ?? 0.5;
}

/**
 * Join songs back to back with short crossfades.
 * Returns { buffer, duration, beats: [{t, bar, energy, song}] } in timeline time.
 */
export function buildMix(songs) {
  const ac = audioContext();
  const parts = songs.map(s => ({ s, start: 0, len: Math.max(1, s.buffer.duration - s.lead - s.tail) }));
  let t = 0;
  parts.forEach((p, i) => { p.start = i ? t - XFADE : 0; t = p.start + p.len; });
  const duration = t;
  const n = Math.ceil(duration * SR);
  const out = ac.createBuffer(2, n, SR);
  const L = out.getChannelData(0), R = out.getChannelData(1);
  parts.forEach((p, i) => {
    const b = p.s.buffer, cl = b.getChannelData(0), cr = b.numberOfChannels > 1 ? b.getChannelData(1) : cl;
    const off = Math.round(p.s.lead * b.sampleRate), o = Math.round(p.start * SR), len = Math.round(p.len * SR);
    const fi = i ? Math.round(XFADE * SR) : Math.round(0.02 * SR);
    const fo = i < parts.length - 1 ? Math.round(XFADE * SR) : Math.round(1.5 * SR);
    const g = p.s.gain;
    for (let k = 0; k < len && o + k < n; k++) {
      let e = g;
      if (k < fi) e *= Math.sin(0.5 * Math.PI * k / fi);
      if (k > len - fo) e *= Math.sin(0.5 * Math.PI * Math.max(0, len - k) / fo);
      L[o + k] += cl[off + k] * e; R[o + k] += cr[off + k] * e;
    }
  });
  // gentle safety limiter so crossfades never clip
  for (const ch of [L, R]) for (let k = 0; k < n; k++) { const v = ch[k]; if (v > 0.98 || v < -0.98) ch[k] = Math.tanh(v); }

  const beats = [];
  parts.forEach((p, i) => {
    const { beats: bt, barPhase, energy } = songBeats(p.s);
    const lo = p.start + (i ? XFADE / 2 : 0), hi = p.start + p.len - (i < parts.length - 1 ? XFADE / 2 : 0);
    bt.forEach((sb, k) => {
      const tt = p.start + sb - p.s.lead;
      if (tt >= lo && tt < hi) beats.push({ t: tt, bar: (k - barPhase) % 4 === 0, energy: energy[k] ?? 0.5, song: i });
    });
  });
  return { buffer: out, duration, beats, starts: parts.map(p => p.start) };
}

// ------------------------------------------------------------------ helpers
function toMono(b) {
  const n = b.length, m = new Float32Array(n), c = b.numberOfChannels;
  for (let ch = 0; ch < c; ch++) { const d = b.getChannelData(ch); for (let i = 0; i < n; i++) m[i] += d[i] / c; }
  return m;
}
function silenceTrim(m, sr) {
  const thr = 0.003, step = Math.round(sr * 0.01);
  let a = 0; while (a < m.length && Math.abs(m[a]) < thr) a += step;
  let z = m.length - 1; while (z > a && Math.abs(m[z]) < thr) z -= step;
  return { lead: Math.max(0, a - step) / sr, tail: Math.max(0, m.length - 1 - z - step) / sr };
}
function loudness(m, lead, tail) {
  let s = 0, c = 0, pk = 0;
  for (let i = 0; i < m.length; i += 4) { const v = m[i]; s += v * v; c++; const a = Math.abs(v); if (a > pk) pk = a; }
  return { rms: Math.sqrt(s / Math.max(1, c)), peak: pk };
}
function waveformPeaks(m, cols) {
  const out = new Float32Array(cols), step = m.length / cols;
  for (let c = 0; c < cols; c++) {
    let mx = 0; const a = Math.floor(c * step), b = Math.floor((c + 1) * step);
    for (let i = a; i < b; i += 8) { const v = Math.abs(m[i]); if (v > mx) mx = v; }
    out[c] = mx;
  }
  return out;
}
