import { analyse } from "./beats.js";
self.onmessage = e => {
  const { id, mono, sr } = e.data;
  try { self.postMessage({ id, result: analyse(mono, sr) }); }
  catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
};
