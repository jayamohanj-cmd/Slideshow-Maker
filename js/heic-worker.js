// Converts one iPhone HEIC photo to a JPEG at working size, off the main page.
// libheif (LGPL-3.0, vendor/libheif) is loaded only when the first HEIC arrives.
// One decoder per worker is reused: libheif frees the previous photo when it decodes the next.
import factory from "../vendor/libheif/libheif-bundle.mjs";

const LONG_SIDE = 2200;     // same working size as PhotoStore uses for JPEGs
let lib = null, decoder = null;

self.onmessage = async e => {
  const { id, buf } = e.data;
  try {
    // Edited / marked-up iPhone photos are saved as HEVC "Range Extensions" (4:4:4, 10-bit).
    // libheif's decoder (libde265) silently garbles those, so refuse them up front.
    if (isRangeExt444(new Uint8Array(buf))) throw new Error("EDITED_444");
    if (!lib) { lib = await factory(); decoder = new lib.HeifDecoder(); }
    const imgs = decoder.decode(new Uint8Array(buf));
    if (!imgs || !imgs.length) throw new Error("not a readable HEIC image");
    const im = imgs.find(i => i.is_primary && i.is_primary()) || imgs[0];
    const w = im.get_width(), h = im.get_height();
    const rgba = new ImageData(w, h);
    await new Promise((res, rej) => im.display(rgba, d => d ? res() : rej(new Error("HEIC decoding failed"))));
    imgs.forEach(i => i.free && i.free());

    // full size -> working size, then JPEG
    const full = await createImageBitmap(rgba);
    const s = Math.min(1, LONG_SIDE / Math.max(w, h));
    const tw = Math.round(w * s), th = Math.round(h * s);
    const c = new OffscreenCanvas(tw, th);
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(full, 0, 0, tw, th);
    full.close();
    const blob = await c.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    self.postMessage({ id, blob, width: tw, height: th });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};

/** True if any hvcC (HEVC config) box in the file is RExt profile with 4:4:4 chroma. */
function isRangeExt444(b) {
  // hvcC payload: version(1) profile(1: space2 tier1 idc5) compat(4) constraint(6) level(1)
  //               segmentation(2) parallelism(1) chroma(1: low 2 bits) ...
  for (let i = 4; i + 20 < b.length; i++) {
    if (b[i] !== 0x68 || b[i + 1] !== 0x76 || b[i + 2] !== 0x63 || b[i + 3] !== 0x43) continue;   // "hvcC"
    const p = i + 4;
    if (b[p] !== 1) continue;                       // configurationVersion
    const profile = b[p + 1] & 0x1f, chroma = b[p + 16] & 0x03;
    if (profile === 4 && chroma === 3) return true;
    if (i > 2_000_000) break;                       // config boxes sit in the header, near the start
  }
  return false;
}
