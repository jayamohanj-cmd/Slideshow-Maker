// Renderer: draws the slideshow at time t. The same function feeds the live player and the
// MP4 export, so what you preview is what you get. All layout is in a 1920x1080 space.
import { shotIndexAt, mulberry } from "./planner.js";

export const VW = 1920, VH = 1080;
export const FONT_DISPLAY = '"Bricolage Grotesque", "Arial Black", sans-serif';
export const FONT_TEXT = '"Work Sans", Arial, sans-serif';

const easeOut = t => { t = clamp01(t); return 1 - (1 - t) ** 3; };
const easeInOut = t => { t = clamp01(t); return t * t * (3 - 2 * t); };
const clamp01 = t => t < 0 ? 0 : t > 1 ? 1 : t;

/**
 * ctx: 2D context of a canvas of any size (drawn scaled to fit 16:9).
 * look(photoIndex) -> { img (full ImageBitmap or thumbnail), focus:{x,y}|null, aspect }
 */
export function renderFrame(ctx, t, plan, look, style) {
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = "#0d0d0c"; ctx.fillRect(0, 0, cw, ch);
  if (!plan || !plan.shots.length) return;
  const s = Math.min(cw / VW, ch / VH);
  ctx.setTransform(s, 0, 0, s, (cw - VW * s) / 2, (ch - VH * s) / 2);
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, VW, VH); ctx.clip();

  const i = shotIndexAt(plan, t);
  const shot = plan.shots[i], prev = plan.shots[i - 1];
  const local = t - shot.t0;
  const tr = shot.trans || { type: "cut" };
  const inTrans = prev && tr.type !== "cut" && local < tr.dur;
  const overPrev = inTrans && (tr.type === "dissolve" || tr.type === "slide");   // these show the last shot underneath
  if (overPrev) drawShot(ctx, prev, t - prev.t0, look, style, 1);
  if (overPrev && tr.type === "dissolve") {
    // fast start, so the change is felt on the beat itself and then settles
    ctx.globalAlpha = easeOut(local / tr.dur);
    drawShot(ctx, shot, local, look, style, 1);
    ctx.globalAlpha = 1;
  } else {
    drawShot(ctx, shot, local, look, style, overPrev ? easeOut(local / tr.dur) : 1);
  }
  if (inTrans && tr.type === "wipe") wipe(ctx, local / tr.dur, tr.rot || 0, plan.palette || [style.accent]);
  if (inTrans && tr.type === "flash") {
    ctx.globalAlpha = 0.6 * (1 - easeOut(local / tr.dur));
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, VW, VH); ctx.globalAlpha = 1;
  }
  ctx.restore();
}

function drawShot(ctx, shot, local, look, style, enter) {
  const dur = shot.t1 - shot.t0;
  const u = clamp01(local / Math.max(0.001, dur));
  const r = mulberry(shot.seed || 7);
  switch (shot.kind) {
    case "kenburns": return kenBurns(ctx, look(shot.items[0]), u, r, 0, 0, VW, VH);
    case "punch": {
      const bold = style.preset === "bold";
      const z = bold ? 1.2 - 0.15 * easeOut(local / Math.min(0.3, dur * 0.7)) - 0.02 * u
                     : 1.14 - 0.10 * easeOut(local / Math.min(0.45, dur * 0.8)) - 0.02 * u;
      const p = look(shot.items[0]);
      if (p.aspect < (VW / VH) * 0.72) {            // a portrait stays whole, on a soft backdrop of itself
        blurBackdrop(ctx, p, 0, 0, VW, VH);
        const ph = VH * 0.94 * z / 1.06, pw = ph * p.aspect;
        ctx.drawImage(p.img, (VW - pw) / 2, (VH - ph) / 2, pw, ph);
        return;
      }
      return photoBox(ctx, p, 0, 0, VW, VH, z, focusOf(p));
    }
    case "block": return block(ctx, shot, local, look, style, r);
    case "split": return split(ctx, shot, local, u, look, r, enter);
    case "title": return titleCard(ctx, shot, local, u, look, style);
    case "end": return endCard(ctx, shot, local, u, look, style);
  }
}

// ------------------------------------------------------------------ shot types
function kenBurns(ctx, p, u, r, x, y, w, h) {
  const zoomIn = r() < 0.6;
  const z0 = zoomIn ? 1.02 : 1.13, z1 = zoomIn ? 1.13 : 1.02;
  const ang = r() * Math.PI * 2, amp = 0.035 + r() * 0.03;
  const f = focusOf(p);
  const k = easeInOut(u) - 0.5;
  const c = { x: f.x + Math.cos(ang) * amp * k, y: f.y + Math.sin(ang) * amp * k };
  const z = z0 + (z1 - z0) * easeInOut(u);
  const boxAsp = w / h;
  if (p.aspect < boxAsp * 0.72) {           // tall photo in a wide box: soft blurred backdrop, photo whole
    blurBackdrop(ctx, p, x, y, w, h);
    const ph = h * 0.94 * (0.98 + 0.04 * u), pw = ph * p.aspect;
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.45)"; ctx.shadowBlur = 40; ctx.shadowOffsetY = 12;
    ctx.drawImage(p.img, x + (w - pw) / 2, y + (h - ph) / 2, pw, ph);
    ctx.restore();
    return;
  }
  photoBox(ctx, p, x, y, w, h, z, c);
}

/** Bold Pop: the photo slides in over a flat field of colour and pulses on every beat. */
function block(ctx, shot, local, look, style, r) {
  const p = look(shot.items[0]);
  ctx.fillStyle = shot.color || style.accent || "#c8236e";
  ctx.fillRect(0, 0, VW, VH);
  const fromLeft = r() < 0.5;
  const pw = p.aspect < 1 ? Math.min(VW * 0.62, VH * p.aspect) : VW * 0.62;
  const e = 0.35 + 0.65 * easeOut(local / 0.22);          // a third of the photo is already in on the beat
  const x = fromLeft ? -pw * (1 - e) : VW - pw + pw * (1 - e);
  // a small punch on each beat inside the shot
  let since = local;
  for (const b of shot.beats || []) if (b - shot.t0 <= local + 1e-6) since = local - (b - shot.t0);
  const z = 1.04 + 0.05 * (1 - easeOut(since / 0.28));
  photoBox(ctx, p, Math.round(x), 0, Math.round(pw), VH, z, focusOf(p));
}

/** Colour bars sweep up through three columns, one colour each. */
function wipe(ctx, prog, rot, palette) {
  const k = prog * 11;                                     // the promo ran this over 11 frames
  const xs = [0, VW / 3, (2 * VW) / 3, VW];
  for (let j = 0; j < 3; j++) {
    const kk = k + 3 - j * 1.2;
    const top = VH * (1 - easeOut(kk / 4)), bot = VH * (1 - easeOut((kk - 3.5) / 4));
    if (bot - top > 1) { ctx.fillStyle = palette[(j + rot) % palette.length]; ctx.fillRect(xs[j], top, xs[j + 1] - xs[j] + 1, bot - top); }
  }
}

function split(ctx, shot, local, u, look, r, enter) {
  const n = shot.items.length, gap = 10;
  const colW = (VW - gap * (n - 1)) / n;
  ctx.fillStyle = "#0d0d0c";
  for (let j = 0; j < n; j++) {
    const p = look(shot.items[j]);
    const x = j * (colW + gap);
    // columns slide in, alternating down / up, a little staggered (from the promo's STEAM section)
    const e = shot.trans?.type === "slide" ? easeOut((local - j * 0.09) / Math.max(0.2, shot.trans.dur)) : 1;
    if (e <= 0) continue;
    const dy = (1 - e) * VH * (j % 2 ? 1 : -1);
    ctx.save();
    ctx.beginPath(); ctx.rect(x - (j ? gap : 0), dy, colW + (j ? gap : 0), VH); ctx.clip();
    ctx.fillRect(x - (j ? gap : 0), dy, colW + (j ? gap : 0), VH);
    const z = 1.03 + 0.06 * (j % 2 ? 1 - u : u);
    photoBox(ctx, p, x, dy, colW, VH, z, focusOf(p));
    ctx.restore();
  }
}

function titleCard(ctx, shot, local, u, look, style) {
  const p = look(shot.items[0]);
  photoBox(ctx, p, 0, 0, VW, VH, 1.08 - 0.05 * u, focusOf(p));
  const g = ctx.createLinearGradient(0, VH * 0.25, 0, VH);
  g.addColorStop(0, "rgba(10,10,9,0.05)"); g.addColorStop(1, "rgba(10,10,9,0.78)");
  ctx.fillStyle = g; ctx.fillRect(0, 0, VW, VH);
  const accent = style.accent || "#e2502b";
  const x = 120, base = VH - 250;
  // accent bar draws across, then the title rises out of a baseline mask
  ctx.fillStyle = accent;
  ctx.fillRect(x, base + 44, 520 * easeOut((local - 0.1) / 0.7), 12);
  bigText(ctx, style.title, x, base, VW - 240, 200, local - 0.25, "#fff");
  if (style.subtitle) {
    ctx.globalAlpha *= easeOut((local - 0.8) / 0.6);
    ctx.font = `500 46px ${FONT_TEXT}`; ctx.fillStyle = "#fff"; ctx.textBaseline = "alphabetic";
    ctx.fillText(style.subtitle, x + 4, base + 130);
    ctx.globalAlpha = 1;
  }
}

function endCard(ctx, shot, local, u, look, style) {
  const p = look(shot.items[0]);
  photoBox(ctx, p, 0, 0, VW, VH, 1.02 + 0.06 * u, focusOf(p));
  ctx.fillStyle = `rgba(10,10,9,${0.25 + 0.4 * easeOut(local / 1.2)})`; ctx.fillRect(0, 0, VW, VH);
  const text = style.endText || "";
  ctx.font = `800 140px ${FONT_DISPLAY}`;
  setTracking(ctx, -0.035);
  let size = 140;
  while (size > 60 && ctx.measureText(text).width > VW - 240) { size -= 6; ctx.font = `800 ${size}px ${FONT_DISPLAY}`; }
  const w = ctx.measureText(text).width;
  bigText(ctx, text, (VW - w) / 2, VH / 2 + size * 0.35, VW - 240, size, local - 0.6, "#fff");
  ctx.fillStyle = style.accent || "#e2502b";
  const bw = 160 * easeOut((local - 1.0) / 0.6);
  ctx.fillRect(VW / 2 - bw / 2, VH / 2 + size * 0.35 + 50, bw, 10);
}

// ------------------------------------------------------------------ drawing helpers
function focusOf(p) { return p.focus || { x: 0.5, y: p.aspect < 1 ? 0.4 : 0.45 }; }

/** Fill box (x,y,w,h) with the photo, cropped to cover, zoomed by z around centre c (0..1). */
export function photoBox(ctx, p, x, y, w, h, z, c) {
  const img = p.img; if (!img) return;
  const iw = img.width, ih = img.height;
  const s = Math.max(w / iw, h / ih) * z;
  const sw = Math.min(iw, w / s), sh = Math.min(ih, h / s);
  const sx = Math.min(Math.max(c.x * iw - sw / 2, 0), iw - sw);
  const sy = Math.min(Math.max(c.y * ih - sh / 2, 0), ih - sh);
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

const _blur = new WeakMap();
function blurBackdrop(ctx, p, x, y, w, h) {
  const src = p.thumb || p.img;
  let c = _blur.get(src);
  if (!c) {
    c = document.createElement("canvas"); c.width = 192; c.height = 108;
    const g = c.getContext("2d");
    g.filter = "blur(7px) brightness(0.55) saturate(1.15)";
    const s = Math.max(232 / src.width, 148 / src.height);
    g.drawImage(src, (192 - src.width * s) / 2, (108 - src.height * s) / 2, src.width * s, src.height * s);
    _blur.set(src, c);
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(c, x, y, w, h);
}

function setTracking(ctx, em) { if ("letterSpacing" in ctx) ctx.letterSpacing = `${em}em`; }

/** Big display text that rises out of its own baseline, fitted to maxW. */
function bigText(ctx, text, x, base, maxW, size, k, color) {
  if (!text) return;
  ctx.font = `800 ${size}px ${FONT_DISPLAY}`;
  setTracking(ctx, -0.035);
  while (size > 50 && ctx.measureText(text).width > maxW) { size -= 6; ctx.font = `800 ${size}px ${FONT_DISPLAY}`; }
  const rise = (1 - easeOut(k / 0.7)) * size * 1.1;
  ctx.save();
  ctx.beginPath(); ctx.rect(0, base - size * 1.05, VW, size * 1.05 + size * 0.28); ctx.clip();
  ctx.fillStyle = color; ctx.textBaseline = "alphabetic";
  ctx.fillText(text, x, base + rise);
  ctx.restore();
  setTracking(ctx, 0);
}
