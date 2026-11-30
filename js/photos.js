// Photos: import (folder or files), EXIF date, thumbnails, and a small cache of full-size images.

const IMG_EXT = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;
const HEIC = /\.(heic|heif)$/i;
export const isImageFile = f => IMG_EXT.test(f.name);
export const isHeic = f => HEIC.test(f.name);

const THUMB = 280;         // thumbnail long side
const FULL = 2200;         // working size for the video (1080p with room to zoom)

/** Every File inside a drop (folders are walked), keeping relative paths for sorting. */
export async function filesFromDrop(dataTransfer) {
  const entries = [...dataTransfer.items].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!entries.length) return [...dataTransfer.files];
  const out = [];
  async function walk(entry, path) {
    if (entry.isFile) {
      const f = await new Promise((res, rej) => entry.file(res, rej));
      out.push(Object.defineProperty(f, "relPath", { value: path + f.name }));
    } else if (entry.isDirectory) {
      if (entry.name.startsWith(".") || entry.name.startsWith("__MACOSX")) return;
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const e of batch) await walk(e, path + entry.name + "/");
      }
    }
  }
  for (const e of entries) await walk(e, "");
  return out;
}

/**
 * Turn image files into photo records with a thumbnail, aspect and date taken.
 * iPhone HEIC photos are converted to JPEG on this computer first (see heic-worker.js),
 * unless the browser can open them itself (Safari).
 */
export async function importPhotos(files, onProgress) {
  const imgs = files.filter(f => (isImageFile(f) || isHeic(f)) && !f.name.startsWith("._"));
  const heicTotal = imgs.filter(isHeic).length;
  const out = new Array(imgs.length);
  const failedHeic = [], editedHeic = [];
  let done = 0, next = 0;
  async function lane() {
    while (next < imgs.length) {
      const i = next++, f = imgs[i];
      try {
        let file = f, thumb = null;
        if (isHeic(f)) {
          try { thumb = await makeThumb(f); }                       // Safari reads HEIC natively
          catch { file = await convertHeic(f); }
        }
        const [t, date] = await Promise.all([thumb || makeThumb(file), exifDate(f)]);
        out[i] = { id: crypto.randomUUID(), file, name: f.relPath || f.webkitRelativePath || f.name,
                   date: date ?? nameDate(f.name) ?? f.lastModified, aspect: t.width / t.height, thumb: t, focus: null, sig: signature(t) };
      } catch (e) {
        if (String(e.message).includes("EDITED_444")) editedHeic.push(f.name);
        else { console.warn("Could not read", f.name, e); if (isHeic(f)) failedHeic.push(f.name); }
      }
      onProgress && onProgress(++done, imgs.length, heicTotal);
    }
  }
  const lanes = Math.max(4, heicPoolSize());
  await Promise.all(Array.from({ length: lanes }, lane));
  stopHeicWorkers();
  const ok = out.filter(Boolean);
  return { photos: ok, heic: heicTotal, failedHeic, editedHeic, failed: imgs.length - ok.length - failedHeic.length - editedHeic.length };
}

// ---- HEIC: a small pool of workers, each with its own libheif decoder
let heicWorkers = [], heicIdle = [], heicWaiting = [], heicJobs = new Map(), heicSeq = 0;
function heicPoolSize() { return Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)); }
function heicWorker() {
  if (heicIdle.length) return Promise.resolve(heicIdle.pop());
  if (heicWorkers.length < heicPoolSize()) {
    const w = new Worker(new URL("./heic-worker.js", import.meta.url), { type: "module" });
    w.onmessage = e => { const j = heicJobs.get(e.data.id); heicJobs.delete(e.data.id); releaseWorker(w); e.data.error ? j.reject(new Error(e.data.error)) : j.resolve(e.data); };
    w.onerror = e => { e.preventDefault?.(); for (const [id, j] of heicJobs) if (j.w === w) { heicJobs.delete(id); j.reject(new Error("HEIC converter crashed")); } heicWorkers = heicWorkers.filter(x => x !== w); w.terminate(); };
    heicWorkers.push(w);
    return Promise.resolve(w);
  }
  return new Promise(res => heicWaiting.push(res));
}
function releaseWorker(w) { const next = heicWaiting.shift(); next ? next(w) : heicIdle.push(w); }
function stopHeicWorkers() { heicWorkers.forEach(w => w.terminate()); heicWorkers = []; heicIdle = []; heicWaiting = []; }
async function convertHeic(f) {
  const buf = await f.arrayBuffer();
  const w = await heicWorker();
  const r = await new Promise((resolve, reject) => { const id = ++heicSeq; heicJobs.set(id, { resolve, reject, w }); w.postMessage({ id, buf }, [buf]); });
  return new File([r.blob], f.name.replace(/\.(heic|heif)$/i, ".jpg"), { type: "image/jpeg", lastModified: f.lastModified });
}

async function makeThumb(file) {
  // decode once at a small size; orientation from EXIF is applied by the browser
  const probe = await createImageBitmap(file, { imageOrientation: "from-image", resizeWidth: THUMB, resizeQuality: "medium" });
  if (probe.height <= probe.width) return probe;
  const h = THUMB, w = Math.round(THUMB * probe.width / probe.height);
  probe.close();
  return createImageBitmap(file, { imageOrientation: "from-image", resizeWidth: w, resizeHeight: h, resizeQuality: "medium" });
}

/** A tiny 12x12 brightness-normalised greyscale print of a photo, to spot burst shots. */
const SIG = 12;
let _sigCanvas = null;
function signature(bmp) {
  _sigCanvas ||= new OffscreenCanvas(SIG, SIG);
  const g = _sigCanvas.getContext("2d", { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, SIG, SIG);
  const d = g.getImageData(0, 0, SIG, SIG).data, out = new Float32Array(SIG * SIG);
  let m = 0;
  for (let i = 0; i < out.length; i++) { out[i] = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]; m += out[i]; }
  m /= out.length;
  for (let i = 0; i < out.length; i++) out[i] -= m;
  return out;
}
/** 0 = identical, larger = more different (about 0-60). */
export function lookAlike(a, b) {
  if (!a?.sig || !b?.sig) return 99;
  let s = 0; for (let i = 0; i < a.sig.length; i++) s += Math.abs(a.sig[i] - b.sig[i]);
  return s / a.sig.length;
}

/** Full-size images, decoded just before they are needed and dropped after (LRU). */
export class PhotoStore {
  constructor(max = 28) { this.max = max; this.map = new Map(); this.pending = new Map(); }
  get(photo) { const b = this.map.get(photo.id); if (b) { this.map.delete(photo.id); this.map.set(photo.id, b); } return b || null; }
  async ensure(list) { await Promise.all(list.map(p => this.load(p))); }
  prefetch(list) { for (const p of list) this.load(p).catch(() => {}); }
  load(photo) {
    if (this.map.has(photo.id)) return Promise.resolve(this.map.get(photo.id));
    if (this.pending.has(photo.id)) return this.pending.get(photo.id);
    const a = photo.aspect;
    const opts = a >= 1 ? { resizeWidth: FULL, resizeHeight: Math.round(FULL / a) } : { resizeHeight: FULL, resizeWidth: Math.round(FULL * a) };
    const pr = createImageBitmap(photo.file, { imageOrientation: "from-image", resizeQuality: "high", ...opts })
      .then(b => { this.pending.delete(photo.id); this.map.set(photo.id, b); this.trim(); return b; })
      .catch(e => { this.pending.delete(photo.id); throw e; });
    this.pending.set(photo.id, pr);
    return pr;
  }
  trim() { while (this.map.size > this.max) { const [k, b] = this.map.entries().next().value; this.map.delete(k); b.close(); } }
  clear() { for (const b of this.map.values()) b.close(); this.map.clear(); }
}

/** DateTimeOriginal from a JPEG's or HEIC's EXIF block, as a ms timestamp (or null). */
export async function exifDate(file) {
  if (isHeic(file)) return heicExifDate(file);
  if (!/\.jpe?g$/i.test(file.name)) return null;
  const buf = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
  if (buf.byteLength < 4 || buf.getUint16(0) !== 0xffd8) return null;
  let o = 2;
  while (o + 4 < buf.byteLength) {
    const marker = buf.getUint16(o), len = buf.getUint16(o + 2);
    if (marker === 0xffe1 && buf.getUint32(o + 4) === 0x45786966) return parseTiff(buf, o + 10);
    if ((marker & 0xff00) !== 0xff00) break;
    o += 2 + len;
  }
  return null;
}
/** Date from a camera-style file name when a photo has no EXIF (phone and cloud-photo uploads):
 *  20261022_092228029_iOS, IMG_20261022_092228, PXL_20261022_092228123, 2026-10-22 09.22.28 */
export function nameDate(name) {
  const m = name.match(/(20\d\d)(\d\d)(\d\d)[_-](\d\d)(\d\d)(\d\d)/) ||
            name.match(/(20\d\d)-(\d\d)-(\d\d)[ _T](\d\d)[.:_ -](\d\d)[.:_ -](\d\d)/);
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return null;
  return new Date(y, mo - 1, d, h, mi, se).getTime();
}
/** HEIC keeps EXIF as an item inside the file: find its "Exif\0\0" + TIFF header and read that. */
async function heicExifDate(file) {
  const CHUNK = 512 * 1024;
  for (let start = 0; start < file.size; start += CHUNK - 16) {
    const v = new DataView(await file.slice(start, start + CHUNK).arrayBuffer());
    for (let i = 0; i + 10 < v.byteLength; i++) {
      if (v.getUint32(i) !== 0x45786966 || v.getUint16(i + 4) !== 0) continue;   // "Exif\0\0"
      const bo = v.getUint32(i + 6);
      if (bo === 0x4d4d002a || bo === 0x49492a00) {                            // "MM\0*" / "II*\0"
        // re-read from the TIFF header so the whole EXIF block is in one view
        const tv = new DataView(await file.slice(start + i + 6, start + i + 6 + 128 * 1024).arrayBuffer());
        return parseTiff(tv, 0);
      }
    }
  }
  return null;
}
function parseTiff(v, t) {
  try {
    const le = v.getUint16(t) === 0x4949;
    const u16 = o => v.getUint16(o, le), u32 = o => v.getUint32(o, le);
    const readIfd = (off, want) => {
      const n = u16(t + off), res = {};
      for (let i = 0; i < n; i++) {
        const e = t + off + 2 + i * 12, tag = u16(e);
        if (want.includes(tag)) res[tag] = { type: u16(e + 2), count: u32(e + 4), val: e + 8 };
      }
      return res;
    };
    const str = ent => { const off = ent.count > 4 ? t + u32(ent.val) : ent.val; let s = ""; for (let i = 0; i < ent.count - 1; i++) s += String.fromCharCode(v.getUint8(off + i)); return s; };
    const ifd0 = readIfd(u32(t + 4), [0x8769, 0x0132]);
    let s = null;
    if (ifd0[0x8769]) { const ex = readIfd(u32(ifd0[0x8769].val), [0x9003, 0x9004]); s = ex[0x9003] ? str(ex[0x9003]) : ex[0x9004] ? str(ex[0x9004]) : null; }
    if (!s && ifd0[0x0132]) s = str(ifd0[0x0132]);
    const m = s && s.match(/(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
    return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : null;
  } catch { return null; }
}
