// Planner: music beats + photos -> a list of shots, every cut on a beat.
//
// plan = { duration, shots: [{ t0, t1, kind, items: [photoIndex...], trans, seed, beats: [...], color? }],
//          notes: [string] }
// kinds: "title" | "end" | "kenburns" | "punch" | "split" | "block"
// trans: "cut" | "dissolve" | "slide" | "wipe" | "flash", with dur in seconds
//
// style.pace: "auto" (fit the photos to the music) or a fixed number of beats per photo (1, 2, 4, 8)
// style.transSpeed: 0.5 (quick) ... 2 (smooth); scales every transition's length

export const PRESETS = {
  clean: {
    name: "Clean & Calm",
    maxBeats: 4,             // auto pace: longest a photo stays (beats) before photos start repeating
    energyPull: 0.9,         // how much louder parts speed up the cuts
    punchBelowBeats: 1.5,    // shots this short in loud parts become punch-ins
    group: 2,                // portraits side by side
  },
  bold: {
    name: "Bold Pop",
    maxBeats: 3,
    energyPull: 1.4,
    punchBelowBeats: 1.5,
    group: 3,
  },
};
export const DEFAULT_PALETTE = ["#c8236e", "#f2b705", "#2f8f6b", "#2b5fd9", "#e85d2a"];

export function makePlan({ photos, beats, duration, style }) {
  const bold = style.preset === "bold";
  const P = PRESETS[style.preset] || PRESETS.clean;
  const notes = [];
  const shots = [];
  if (!photos.length || !beats.length || duration <= 0) return { duration, shots, notes };
  const rnd = mulberry(hash(style.seed ?? 1));
  const sp = Math.max(0.25, Math.min(3, style.transSpeed ?? 1));
  const palette = (style.palette && style.palette.length ? style.palette : DEFAULT_PALETTE);
  const pace = style.pace && style.pace !== "auto" ? Number(style.pace) : 0;

  // ---- 1. units: portraits side by side (2 up, or 3 up in Bold Pop); everything else one per shot
  //      (never two shots of the same burst side by side: look a little further for partners)
  let units = [];
  const tall = i => photos[i] && photos[i].aspect < 0.9;
  const queue = photos.map((_, i) => i);
  while (queue.length) {
    const i = queue.shift();
    const items = [i];
    if (tall(i)) {
      for (let k = 0; k < queue.length && k < 3 && items.length < P.group; k++) {
        const j = queue[k];
        if (!tall(j)) break;
        if (items.every(x => !isBurst(photos[x], photos[j]))) { items.push(j); queue.splice(k, 1); k--; }
      }
    }
    units.push({ kind: items.length > 1 ? "split" : "single", items });
  }

  // ---- 2. title and end cards take the first / last photo as their background
  let cs = 0, ce = duration;
  const barTimes = beats.filter(b => b.bar).map(b => b.t);
  if (style.title && units.length > 2) {
    const t1 = barTimes.find(t => t >= 3.2) ?? Math.min(4, duration / 4);
    shots.push({ t0: 0, t1, kind: "title", items: units.shift().items, trans: { type: "cut" } });
    cs = t1;
  }
  let endShot = null;
  if (style.endText && units.length > 2) {
    const t0 = [...barTimes].reverse().find(t => t <= duration - 4.5 && t > cs + 4) ?? Math.max(cs, duration - 5);
    endShot = { t0, t1: duration, kind: "end", items: units.pop().items, trans: { type: "dissolve", dur: Math.min(0.8 * sp, 2) } };
    ce = t0;
  }

  // ---- 3 + 4. cut points between cs and ce, on the beats
  let grid = beats.filter(b => b.t > cs + 0.05 && b.t < ce - 0.05);
  let cuts;
  const repeatTo = (n) => {                    // too few photos: show them again, shuffled, rather than hold long
    const passes = Math.ceil(n / units.length);
    if (passes > 1) {
      const base = units.slice();
      for (let k = 1; k < passes; k++) units = units.concat(shuffle(base.slice(), rnd));
      notes.push(`Photos are shown ${passes} times to fill the music. Add more photos for a slideshow with no repeats.`);
    }
    units = units.slice(0, n);
  };
  if (pace) {
    // fixed pace: a cut every `pace` beats, counted from the first bar line so 4 and 8 land on bars
    const B = grid.length + 1;
    let first = 1; while (first < B && !grid[first - 1]?.bar) first++;
    let c0 = first; while (c0 - pace >= 1) c0 -= pace;
    cuts = [0];
    for (let k = c0; k < B; k += pace) cuts.push(k);
    if (cuts.length > 2 && B - cuts[cuts.length - 1] < Math.max(1, pace / 2)) cuts.pop();   // no stub at the end
    cuts.push(B);
    const n = cuts.length - 1;
    if (units.length > n) {
      const drop = units.length - n;
      units = thinEvenly(units, n);
      notes.push(`At this pace ${drop} photo${drop > 1 ? "s don't" : " doesn't"} fit the music. Choose a faster pace, add a song, or use Auto.`);
    } else repeatTo(n);
  } else {
    const span = () => grid.length + 1;
    if (span() < units.length) {
      grid = withHalfBeats(grid);
      notes.push("Lots of photos for this much music, so some cuts land on half-beats.");
    }
    if (span() < units.length) {
      const keep = span(), drop = units.length - keep;
      units = thinEvenly(units, keep);
      notes.push(`${drop} photo${drop > 1 ? "s" : ""} didn't fit the music and ${drop > 1 ? "were" : "was"} left out. Add another song or remove some photos.`);
    }
    // aim the average at 3/4 of the limit: loud parts speed up and quiet parts slow down around it
    const avg = P.maxBeats * 0.75;
    if (span() > units.length * avg) repeatTo(Math.ceil(span() / avg));
    // weight each interval by loudness, then snap the cuts to beats / bars
    const energies = [grid[0]?.energy ?? 0.5, ...grid.map(b => b.energy)];
    const w = energies.map(e => 1 + P.energyPull * (e - 0.5));
    const cum = [0]; w.forEach(x => cum.push(cum[cum.length - 1] + x));
    const total = cum[cum.length - 1];
    const U = units.length, B = grid.length + 1;
    const r = B / U;
    const step = r >= 6 ? 4 : r >= 3 ? 2 : 1;
    const isBarK = k => (k === 0 || k === B) || (grid[k - 1]?.bar ?? false);
    const okAt = k => step === 4 ? isBarK(k) : step === 2 ? (barOffset(grid, k) % 2 === 0) : true;
    cuts = [0];
    for (let u = 1; u < U; u++) {
      const ideal = invCum(cum, total * u / U);
      const prev = cuts[cuts.length - 1];
      const maxK = B - (U - u);
      let best = -1, bestD = Infinity;
      for (let k = Math.max(prev + 1, Math.floor(ideal) - 4); k <= Math.min(maxK, Math.ceil(ideal) + 4); k++) {
        const d = Math.abs(k - ideal) + (okAt(k) ? 0 : 1.6);
        if (d < bestD) { bestD = d; best = k; }
      }
      cuts.push(best < 0 ? Math.min(prev + 1, maxK) : best);
    }
    cuts.push(B);
  }

  // ---- 5. shots
  const edges = [cs, ...grid.map(b => b.t), ce];
  const energies = [grid[0]?.energy ?? 0.5, ...grid.map(b => b.energy)];
  const isBarAt = k => k > 0 && (grid[k - 1]?.bar ?? false);
  const cap = (d, len) => Math.min(d * sp, len * 0.45);
  let sinceWipe = 0, colourIdx = Math.floor(rnd() * palette.length);
  for (let u = 0; u < units.length; u++) {
    const a = cuts[u], b = cuts[u + 1];
    const t0 = edges[a], t1 = edges[b], len = t1 - t0;
    const nBeats = b - a;
    const e = energies.slice(a, b).reduce((x, y) => x + y, 0) / Math.max(1, nBeats);
    const unit = units[u];
    let kind, trans, color;
    if (unit.kind === "split") {
      kind = "split";
      trans = { type: "slide", dur: cap(bold ? 0.35 : 0.4, len) };
    } else if (bold) {
      kind = nBeats <= P.punchBelowBeats ? "punch" : (nBeats >= 3 || rnd() < 0.6 ? "block" : "punch");
      if (kind === "block") { colourIdx = (colourIdx + 1) % palette.length; color = palette[colourIdx]; }
      if (isBarAt(a) && sinceWipe >= 6) { trans = { type: "wipe", dur: cap(0.4, len), rot: colourIdx }; sinceWipe = 0; }
      else trans = e > 0.6 ? { type: "flash", dur: cap(0.14, len) } : { type: "cut" };
    } else {
      kind = nBeats <= P.punchBelowBeats && e > 0.55 ? "punch" : "kenburns";
      trans = nBeats >= 2 && e < 0.7 ? { type: "dissolve", dur: cap(0.35, len * 0.25 / 0.45) } : { type: "cut" };
    }
    sinceWipe++;
    shots.push({ t0, t1, kind, items: unit.items, trans, color, seed: Math.floor(rnd() * 1e9), beats: edges.slice(a, b) });
  }
  if (shots.length && shots[0].kind !== "title" && shots[0].trans.type !== "wipe") shots[0].trans = { type: "cut" };
  if (endShot) shots.push(endShot);
  return { duration, shots, notes, beatsPerShot: (grid.length + 1) / Math.max(1, units.length), palette };
}


/** Index of the shot playing at time t (binary search). */
export function shotIndexAt(plan, t) {
  const s = plan.shots;
  let lo = 0, hi = s.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (s[m].t0 <= t) lo = m; else hi = m - 1; }
  return lo;
}

/** Photo indices needed between t and t + ahead seconds (for decoding in advance). */
export function photosNeeded(plan, t, ahead = 0) {
  if (!plan.shots.length) return [];
  const set = new Set();
  let i = shotIndexAt(plan, t);
  if (i > 0) plan.shots[i - 1].items.forEach(x => set.add(x));    // previous shot shows during transitions
  for (; i < plan.shots.length && plan.shots[i].t0 <= t + ahead; i++) plan.shots[i].items.forEach(x => set.add(x));
  return [...set];
}

// ------------------------------------------------------------------ helpers
/** Two frames of the same moment (burst / near-repeat): look alike and, usually, seconds apart. */
export function isBurst(a, b) {
  if (!a?.sig || !b?.sig) return false;
  let s = 0; for (let i = 0; i < a.sig.length; i++) s += Math.abs(a.sig[i] - b.sig[i]);
  const d = s / a.sig.length;                      // ~0 identical, ~60 unrelated
  return d < 30 || (d < 46 && Math.abs(a.date - b.date) <= 15_000);
}
function withHalfBeats(grid) {
  const out = [];
  grid.forEach((b, i) => {
    out.push(b);
    const n = grid[i + 1];
    if (n) out.push({ t: (b.t + n.t) / 2, bar: false, energy: (b.energy + n.energy) / 2, half: true });
  });
  return out;
}
function barOffset(grid, k) {
  // beats since the last bar line before edge k
  let c = 0;
  for (let j = k - 1; j >= 0; j--) { if (grid[j].half) continue; if (grid[j].bar) return c; c++; }
  return c;
}
function invCum(cum, v) {
  let lo = 0, hi = cum.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m + 1] < v) lo = m + 1; else hi = m; }
  const a = cum[lo], b = cum[lo + 1] ?? a;
  return lo + (b > a ? (v - a) / (b - a) : 0);
}
function thinEvenly(arr, keep) {
  const out = [];
  for (let i = 0; i < keep; i++) out.push(arr[Math.floor(i * arr.length / keep)]);
  return out;
}
function shuffle(a, rnd) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
export function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function hash(x) { let h = 2166136261; for (const c of String(x)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }
