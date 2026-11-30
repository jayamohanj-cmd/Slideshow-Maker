// Beat finder. Pure functions (no DOM), so it can run in a browser or in Node tests.
//
// analyse(mono, sampleRate) -> { bpm, period, beats[], downbeatPhase, energy[] }
//   1. onset envelope: spectral flux of a log-magnitude spectrum (~86 frames/s)
//   2. tempo: autocorrelation of the envelope, weighted towards ~120 BPM
//   3. beats: dynamic-programming beat tracker (Ellis 2007), follows small tempo drift
//   4. bars: which of the 4 beat phases carries the most low-frequency (kick) energy
//   5. energy: loudness per beat, 0..1 within the song (loud parts get faster cuts)
//
// gridBeats(bpm, offset, duration) builds an even grid for "Tap tempo" overrides.

const TARGET_SR = 11025;
const FFT_N = 1024;
const HOP = 128;

export function analyse(mono, sampleRate) {
  const { x, sr } = downsample(mono, sampleRate);
  const fps = sr / HOP;
  const { flux, lowFlux, rms } = spectralFlux(x);
  const env = normalise(localContrast(flux, Math.round(fps * 0.4)));
  const lowEnv = normalise(localContrast(lowFlux, Math.round(fps * 0.4)));

  const period = estimatePeriod(env, fps);          // in envelope frames
  const beatFrames = trackBeats(env, period);
  // an attack registers in the flux when it reaches ~70% into the Hann window (measured on
  // synth tracks with a known grid), so time each frame there rather than at its start
  const beats = beatFrames.map(f => (f * HOP + 0.7 * FFT_N) / sr);
  const bpm = 60 * fps / period;

  const downbeatPhase = pickDownbeat(beatFrames, lowEnv, env);
  const energy = beatEnergy(beatFrames, rms);
  return { bpm, beats, downbeatPhase, energy, duration: mono.length / sampleRate };
}

/** Even beat grid from a tapped tempo: beats at offset + k * 60/bpm inside [0, duration). */
export function gridBeats(bpm, offset, duration) {
  const p = 60 / bpm, out = [];
  let t = offset % p; if (t < 0) t += p;
  for (; t < duration; t += p) out.push(t);
  return out;
}

/** Tempo from tap times (seconds). Uses the median gap so one sloppy tap doesn't matter. */
export function tapTempo(taps) {
  if (taps.length < 4) return null;
  const gaps = [];
  for (let i = 1; i < taps.length; i++) gaps.push(taps[i] - taps[i - 1]);
  gaps.sort((a, b) => a - b);
  const g = gaps[gaps.length >> 1];
  let bpm = 60 / g;
  while (bpm < 70) bpm *= 2;
  while (bpm > 190) bpm /= 2;
  // phase: average where the taps fall within the beat
  const p = 60 / bpm;
  let sx = 0, sy = 0;
  for (const t of taps) { const a = 2 * Math.PI * (t % p) / p; sx += Math.cos(a); sy += Math.sin(a); }
  let offset = (Math.atan2(sy, sx) / (2 * Math.PI)) * p; if (offset < 0) offset += p;
  return { bpm, offset };
}

// ------------------------------------------------------------------ internals

function downsample(mono, sampleRate) {
  const k = Math.max(1, Math.round(sampleRate / TARGET_SR));
  const n = Math.floor(mono.length / k);
  const x = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++) {
    let s = 0;
    for (let m = 0; m < k; m++) s += mono[j++];
    x[i] = s / k;
  }
  return { x, sr: sampleRate / k };
}

function spectralFlux(x) {
  const nFrames = Math.max(0, Math.floor((x.length - FFT_N) / HOP) + 1);
  const half = FFT_N / 2;
  const win = new Float32Array(FFT_N);
  for (let i = 0; i < FFT_N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / FFT_N);
  const re = new Float64Array(FFT_N), im = new Float64Array(FFT_N);
  let prev = new Float32Array(half), cur = new Float32Array(half);
  const flux = new Float32Array(nFrames), lowFlux = new Float32Array(nFrames), rms = new Float32Array(nFrames);
  const lowBin = Math.max(2, Math.round(150 / (TARGET_SR / FFT_N)));   // < ~150 Hz = kick drum
  for (let f = 0; f < nFrames; f++) {
    const o = f * HOP;
    let e = 0;
    for (let i = 0; i < FFT_N; i++) { const v = x[o + i]; re[i] = v * win[i]; im[i] = 0; e += v * v; }
    rms[f] = Math.sqrt(e / FFT_N);
    fft(re, im);
    let s = 0, sl = 0;
    for (let b = 1; b < half; b++) {
      const m = Math.log1p(100 * Math.hypot(re[b], im[b]));
      cur[b] = m;
      const d = m - prev[b];
      if (d > 0) { s += d; if (b < lowBin) sl += d; }
    }
    flux[f] = s; lowFlux[f] = sl;
    const t = prev; prev = cur; cur = t;
  }
  return { flux, lowFlux, rms };
}

/** Subtract a moving average and keep the positive part, so steady loudness doesn't count. */
function localContrast(a, w) {
  const n = a.length, out = new Float32Array(n);
  let acc = 0;
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { acc += a[i]; pre[i + 1] = acc; }
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - w), hi = Math.min(n, i + w + 1);
    const mean = (pre[hi] - pre[lo]) / (hi - lo);
    out[i] = Math.max(0, a[i] - mean);
  }
  return out;
}

function normalise(a) {
  let s = 0;
  for (const v of a) s += v * v;
  const sd = Math.sqrt(s / Math.max(1, a.length)) || 1;
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] / sd;
  return out;
}

function estimatePeriod(env, fps) {
  const minLag = Math.floor(fps * 60 / 200), maxLag = Math.ceil(fps * 60 / 60);
  const n = env.length;
  const ac = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += env[i] * env[i - lag];
    ac[lag] = s / (n - lag);
  }
  // weight: log-Gaussian around 120 BPM (people tap near there), 1.0 octave wide
  const centre = fps * 60 / 120;
  let best = minLag, bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    // include the 2x lag so a strong half-time pulse supports this tempo
    const support = ac[lag] + 0.5 * (2 * lag <= maxLag + 1 ? ac[2 * lag] || 0 : 0);
    const w = Math.exp(-0.5 * (Math.log2(lag / centre) / 0.9) ** 2);
    const score = support * w;
    if (score > bestScore) { bestScore = score; best = lag; }
  }
  // parabolic refinement of the peak
  const a = ac[best - 1], b = ac[best], c = ac[best + 1];
  const den = a - 2 * b + c;
  const shift = den !== 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den)) : 0;
  return best + shift;
}

/** Ellis DP beat tracker: each beat = onset strength + best previous beat ~one period back. */
function trackBeats(env, period, tightness = 100) {
  const n = env.length;
  if (!n) return [];
  const score = new Float64Array(n), back = new Int32Array(n).fill(-1);
  const lo = Math.round(period / 2), hi = Math.round(period * 2);
  for (let t = 0; t < n; t++) {
    let best = 0, arg = -1;
    for (let p = t - hi; p <= t - lo; p++) {
      if (p < 0) continue;
      const r = Math.log((t - p) / period);
      const v = score[p] - tightness * r * r;
      if (arg < 0 || v > best) { best = v; arg = p; }
    }
    score[t] = env[t] + (arg >= 0 ? Math.max(0, best) : 0);
    back[t] = arg >= 0 && best > 0 ? arg : -1;
  }
  // end on the strongest score in the last period
  let end = n - 1, bestEnd = -Infinity;
  for (let t = Math.max(0, n - Math.ceil(period)); t < n; t++) if (score[t] > bestEnd) { bestEnd = score[t]; end = t; }
  const beats = [];
  for (let t = end; t >= 0; t = back[t]) { beats.push(t); if (back[t] < 0) break; }
  beats.reverse();
  return fillGaps(beats, period, n);
}

/** Quiet intros/outros can leave holes; fill them with the steady period so cuts continue. */
function fillGaps(beats, period, n) {
  if (!beats.length) return beats;
  const out = [];
  for (let t = beats[0] - period; t >= 0; t -= period) out.unshift(Math.round(t));
  for (let i = 0; i < beats.length; i++) {
    if (i) {
      const gap = beats[i] - beats[i - 1];
      const k = Math.round(gap / period);
      for (let j = 1; j < k; j++) out.push(Math.round(beats[i - 1] + gap * j / k));
    }
    out.push(beats[i]);
  }
  for (let t = beats[beats.length - 1] + period; t < n; t += period) out.push(Math.round(t));
  return out;
}

function pickDownbeat(beatFrames, lowEnv, env) {
  const sums = [0, 0, 0, 0];
  for (let i = 0; i < beatFrames.length; i++) {
    const f = beatFrames[i];
    let v = 0;
    for (let d = -2; d <= 2; d++) { const k = f + d; if (k >= 0 && k < env.length) v = Math.max(v, lowEnv[k] * 1.5 + env[k] * 0.5); }
    sums[i % 4] += v;
  }
  return sums.indexOf(Math.max(...sums));
}

function beatEnergy(beatFrames, rms) {
  const e = beatFrames.map((f, i) => {
    const g = beatFrames[i + 1] ?? (f + 40);
    let s = 0, c = 0;
    for (let k = f; k < Math.min(g, rms.length); k++) { s += rms[k] * rms[k]; c++; }
    return c ? Math.sqrt(s / c) : 0;
  });
  // smooth over ~2 bars, then map 10th..95th percentile to 0..1
  const sm = e.map((_, i) => { let s = 0, c = 0; for (let k = i - 4; k <= i + 4; k++) if (k >= 0 && k < e.length) { s += e[k]; c++; } return s / c; });
  const sorted = [...sm].sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.1)] ?? 0, hi = sorted[Math.floor(sorted.length * 0.95)] ?? 1;
  return sm.map(v => Math.max(0, Math.min(1, (v - lo) / ((hi - lo) || 1))));
}

/** In-place iterative radix-2 FFT. */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
