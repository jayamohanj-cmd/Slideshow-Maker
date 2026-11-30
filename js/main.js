import { filesFromDrop, importPhotos, isImageFile, isHeic, PhotoStore } from "./photos.js";
import { loadSong, buildMix, songBeats, isAudioFile, audioContext } from "./audio.js";
import { tapTempo } from "./beats.js";
import { makePlan, mulberry, shotIndexAt, photosNeeded } from "./planner.js";
import { Player } from "./player.js";
import { exportMp4, canExport } from "./export.js";

const $ = id => document.getElementById(id);
const ACCENT = "#c8236e";                               // the tool's paint (cut marks, selection)
// title-card colours (content of the video, not the interface)
const ACCENTS = ["#c8236e", "#f2b705", "#2f8f6b", "#2b5fd9", "#e85d2a", "#f3f0e8"];
const icon = (id, cls = "i") => `<svg class="${cls}" aria-hidden="true"><use href="#i-${id}"/></svg>`;

// ------------------------------------------------------------------ state
const app = {
  photos: [], songs: [], order: "date", plan: null, mix: null, exporting: null,
  style: { preset: "clean", pace: "auto", transSpeed: 1, title: "", subtitle: "", endText: "", accent: ACCENTS[0], seed: 1 },
  store: new PhotoStore(),
};
app.look = i => {
  const p = app.photos[i];
  if (!p) return { img: null, aspect: 1.5 };
  return { img: app.store.get(p) || p.thumb, thumb: p.thumb, focus: p.focus, aspect: p.aspect };
};
const player = new Player($("preview"), app, onTime);
let photoNotes = [];

// ------------------------------------------------------------------ importing
async function addFiles(files) {
  const imgs = files.filter(f => isImageFile(f) || isHeic(f));
  const auds = files.filter(isAudioFile);
  if (imgs.length) await addPhotos(imgs);
  if (auds.length) await addSongs(auds);
  if (!imgs.length && !auds.length && files.length) toastNote("Those files aren't photos or songs this tool can read.");
  // lead the teacher to whatever is still missing
  if (imgs.length && !app.songs.length) selectTab("music");
  else if (auds.length && !app.photos.length) selectTab("photos");
}

async function addPhotos(files) {
  selectTab("photos");
  const prog = $("photoProgress");
  prog.hidden = false; $("photoDrop").dataset.empty = "false";
  const { photos, failedHeic, editedHeic, failed } = await importPhotos(files, (d, n, heic) =>
    setProgress(prog, d / n, `Reading photos ${d} of ${n}` + (heic ? ` · converting ${heic} iPhone photo${heic > 1 ? "s" : ""}` : "")));
  prog.hidden = true;
  const have = new Set(app.photos.map(p => p.name + p.file.size));
  app.photos.push(...photos.filter(p => !have.has(p.name + p.file.size)));
  sortPhotos();
  const msgs = [];
  const names = a => a.slice(0, 3).join(", ") + (a.length > 3 ? ` and ${a.length - 3} more` : "");
  if (editedHeic.length) msgs.push(`${editedHeic.length} edited iPhone photo${editedHeic.length > 1 ? "s were" : " was"} left out (${names(editedHeic)}). Photos changed in the iPhone's editor or marked up are saved in a HEIC format this tool can't read yet. Save ${editedHeic.length > 1 ? "them" : "it"} as JPEG and add again: on Windows, open in the Photos app → … → Save as → .jpg; on an iPhone, share or AirDrop with Options → Automatic.`);
  if (failedHeic.length) msgs.push(`${failedHeic.length} iPhone photo${failedHeic.length > 1 ? "s" : ""} couldn't be converted (${names(failedHeic)}). Save ${failedHeic.length > 1 ? "them" : "it"} as JPEG and add again.`);
  if (failed) msgs.push(`${failed} file${failed > 1 ? "s" : ""} could not be read.`);
  photoNotes = msgs;
  renderPhotos(); replan();
}

async function addSongs(files) {
  selectTab("music");
  const prog = $("musicProgress");
  prog.hidden = false; $("musicDrop").dataset.empty = "false";
  for (let i = 0; i < files.length; i++) {
    setProgress(prog, i / files.length, `Finding the beat in “${files[i].name}”`);
    try { app.songs.push(await loadSong(files[i])); }
    catch (e) { console.error(e); toastNote(`Couldn't read “${files[i].name}”. Try an MP3 or WAV version.`); }
    renderSongs();
  }
  prog.hidden = true;
  renderSongs();
  remix();
}

function sortPhotos() {
  const by = app.order;
  if (by === "date") app.photos.sort((a, b) => a.date - b.date || a.name.localeCompare(b.name, undefined, { numeric: true }));
  else if (by === "name") app.photos.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  else if (by === "shuffle") { const r = mulberry(app.style.seed * 31 + 7); for (let i = app.photos.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [app.photos[i], app.photos[j]] = [app.photos[j], app.photos[i]]; } }
}

// ------------------------------------------------------------------ planning
let mixChanged = false;
function remix() {
  app.mix = app.songs.length ? buildMix(app.songs) : null;
  mixChanged = true; waveCache = null;
  replan();
}
let replanTimer = 0;
function replan() {
  clearTimeout(replanTimer);
  replanTimer = setTimeout(() => {
    app.plan = app.mix ? makePlan({ photos: app.photos, beats: app.mix.beats, duration: app.mix.duration, style: app.style }) : null;
    if (player.pos > (app.mix?.duration || 0)) player.pos = 0;
    if (player.playing && mixChanged) player.play(Math.min(player.time(), (app.mix?.duration || 0)));
    else if (!player.playing) primeAndDraw(player.pos);
    if (!app.mix && player.playing) player.pause();
    mixChanged = false;
    updateStatus();
    drawStrip();
    onTime(player.time(), player.playing);
  }, 120);
}
async function primeAndDraw(t) {
  // paused at the very start: show the title card fully drawn rather than its first blank frame
  if (t === 0 && app.plan?.shots[0]?.kind === "title") t = Math.min(1.8, app.plan.shots[0].t1 - 0.1);
  player.draw(t);
  if (!app.plan) return;
  await app.store.ensure(photosNeeded(app.plan, t, 0).map(i => app.photos[i]).filter(Boolean)).catch(() => {});
  if (!player.playing) player.draw(t);
}

/** Everything that says how far along the slideshow is: title, status pill, first-run checklist, the finding line. */
function updateStatus() {
  const n = app.photos.length, s = app.songs.length;
  const ready = !!(app.plan && app.plan.shots.length);
  $("showName").textContent = app.style.title || "New slideshow";
  const pill = $("status");
  pill.className = "pill" + (app.exporting ? " busy" : ready ? " ready" : "");
  pill.textContent = app.exporting ? `Exporting ${Math.round(app.exporting.frac * 100)}%`
    : ready ? `Ready · ${fmt(app.mix.duration)}` : !n && !s ? "Add photos and a song" : !n ? "Add photos" : "Add a song";
  for (const id of ["play", "fullscreen", "fullscreen2", "reshuffle", "export"]) $(id).disabled = !ready || (id === "export" && !!app.exporting);
  $("screenEmpty").hidden = ready;
  $("needPhotos").classList.toggle("done", n > 0);
  $("needMusic").classList.toggle("done", s > 0);
  $("needPhotos").querySelector("small").textContent = n ? `${n} photo${n === 1 ? "" : "s"} added` : "a folder of JPG, PNG or iPhone photos";
  $("needMusic").querySelector("small").textContent = s ? `${s} song${s === 1 ? "" : "s"} added` : "MP3, M4A or WAV, one or several";

  const f = $("stats");
  if (ready) {
    const shots = app.plan.shots.length, d = app.mix.duration;
    f.innerHTML = `<b>${n} photo${n === 1 ? "" : "s"}</b> on <b>${fmt(d)}</b> of music: a new picture about every <b>${(d / shots).toFixed(1)} s</b>, each cut on a beat.`;
  } else if (n) f.innerHTML = `<b>${n} photo${n === 1 ? "" : "s"}</b> added. Add a song and they'll be cut to its beat.`;
  else if (s) f.innerHTML = `<b>${s} song${s === 1 ? "" : "s"}</b>, ${fmt(app.mix?.duration || 0)} of music. Add photos to lay on it.`;
  else f.textContent = "Drop photos and songs anywhere on this page. They stay on this computer.";
  const notes = [...photoNotes, ...(app.plan?.notes || [])];
  $("notes").innerHTML = notes.map(x => `<li>${esc(x)}</li>`).join("");
}

// ------------------------------------------------------------------ tabs
const TABS = ["photos", "music", "look"];
function selectTab(name) {
  for (const t of TABS) {
    const on = t === name, tab = $("tab-" + t);
    tab.setAttribute("aria-selected", on); tab.tabIndex = on ? 0 : -1;
    $("pane-" + t).hidden = !on;
  }
  if (name === "music") requestAnimationFrame(() => songsEl.querySelectorAll(".song").forEach(li => drawWave(li.querySelector("canvas.wave"), app.songs.find(s => s.id === li.dataset.id))));
}
TABS.forEach((t, i) => {
  const tab = $("tab-" + t);
  tab.addEventListener("click", () => selectTab(t));
  tab.addEventListener("keydown", e => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    const next = TABS[(i + d + TABS.length) % TABS.length];
    selectTab(next); $("tab-" + next).focus();
  });
});

// ------------------------------------------------------------------ photos
const slidesEl = $("slides");
function renderPhotos() {
  const n = app.photos.length;
  $("photoDrop").dataset.empty = n ? "false" : "true";
  $("photoCount").textContent = n ? n : "";
  $("order").value = app.order;
  const frag = document.createDocumentFragment();
  app.photos.forEach((p, i) => {
    const el = document.createElement("div");
    el.className = "slide"; el.draggable = true; el.tabIndex = 0; el.dataset.i = i;
    el.setAttribute("role", "button");
    el.setAttribute("aria-label", `Photo ${i + 1}, ${p.name.split("/").pop()}. Enter to set what stays in frame, Delete to remove.`);
    const c = document.createElement("canvas");
    c.width = c.height = 160;
    const g = c.getContext("2d");
    const s = Math.max(160 / p.thumb.width, 160 / p.thumb.height);
    g.drawImage(p.thumb, (160 - p.thumb.width * s) / 2, (160 - p.thumb.height * s) / 2, p.thumb.width * s, p.thumb.height * s);
    el.append(c);
    const num = document.createElement("span"); num.className = "num"; num.textContent = i + 1; el.append(num);
    if (p.focus) { const pin = document.createElement("i"); pin.className = "pin"; el.append(pin); }
    frag.append(el);
  });
  slidesEl.replaceChildren(frag);
  lastShot = -1;
}
let dragFrom = -1;
slidesEl.addEventListener("dragstart", e => { const s = e.target.closest(".slide"); if (!s) return; dragFrom = +s.dataset.i; s.classList.add("dragging"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/x-slide", "1"); });
slidesEl.addEventListener("dragend", () => { dragFrom = -1; slidesEl.querySelectorAll(".dragging,.drop-before").forEach(x => x.classList.remove("dragging", "drop-before")); });
slidesEl.addEventListener("dragover", e => {
  if (dragFrom < 0) return;
  e.preventDefault(); e.stopPropagation();
  slidesEl.querySelectorAll(".drop-before").forEach(x => x.classList.remove("drop-before"));
  e.target.closest(".slide")?.classList.add("drop-before");
});
slidesEl.addEventListener("drop", e => {
  if (dragFrom < 0) return;
  e.preventDefault(); e.stopPropagation();
  const s = e.target.closest(".slide"); if (!s) return;
  let to = +s.dataset.i;
  const [p] = app.photos.splice(dragFrom, 1);
  if (to > dragFrom) to--;
  app.photos.splice(to, 0, p);
  app.order = "custom"; $("order").querySelector('[value=custom]').hidden = false;
  renderPhotos(); replan();
});
slidesEl.addEventListener("click", e => { const s = e.target.closest(".slide"); if (s) openFocus(+s.dataset.i); });
slidesEl.addEventListener("keydown", e => {
  const s = e.target.closest(".slide"); if (!s) return;
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openFocus(+s.dataset.i); }
  if (e.key === "Delete" || e.key === "Backspace") { const i = +s.dataset.i; app.photos.splice(i, 1); renderPhotos(); replan(); slidesEl.children[Math.min(i, app.photos.length - 1)]?.focus(); }
});
$("order").addEventListener("change", e => { app.order = e.target.value; sortPhotos(); renderPhotos(); replan(); });
$("clearPhotos").addEventListener("click", () => {
  if (!confirm(`Remove all ${app.photos.length} photos from this slideshow? Your files are not touched.`)) return;
  app.photos = []; app.store.clear(); photoNotes = []; renderPhotos(); replan();
});

// focus dialog
let focusIdx = -1;
async function openFocus(i) {
  focusIdx = i;
  const p = app.photos[i], dlg = $("focusDlg"), c = $("focusCanvas");
  const img = await app.store.load(p).catch(() => p.thumb);
  const maxW = Math.min(940, innerWidth * 0.86), maxH = innerHeight * 0.66;
  const s = Math.min(maxW / img.width, maxH / img.height);
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  dlg.showModal();
  placeCross(p.focus || { x: 0.5, y: p.aspect < 1 ? 0.4 : 0.45 });
}
function placeCross(f) { const c = $("focusCanvas"), x = $("cross"); x.style.left = (c.offsetLeft + f.x * c.offsetWidth) + "px"; x.style.top = (c.offsetTop + f.y * c.offsetHeight) + "px"; }
$("focusCanvas").addEventListener("click", e => {
  const r = e.target.getBoundingClientRect();
  const f = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  app.photos[focusIdx].focus = f; placeCross(f);
});
$("focusReset").addEventListener("click", () => { const p = app.photos[focusIdx]; p.focus = null; placeCross({ x: 0.5, y: p.aspect < 1 ? 0.4 : 0.45 }); });
$("focusRemove").addEventListener("click", () => { app.photos.splice(focusIdx, 1); $("focusDlg").close(); });
$("focusDlg").addEventListener("close", () => { renderPhotos(); replan(); });
$("focusDone").addEventListener("click", () => $("focusDlg").close());

// ------------------------------------------------------------------ music
const songsEl = $("songs");
function renderSongs() {
  $("musicDrop").dataset.empty = app.songs.length || !$("musicProgress").hidden ? "false" : "true";
  $("musicCount").textContent = app.songs.length || "";
  songsEl.replaceChildren(...app.songs.map((s, i) => songRow(s, i)));
}
function songRow(s, i) {
  const li = document.createElement("li");
  li.className = "song"; li.dataset.id = s.id;
  const sb = songBeats(s);
  const ms = Math.round(s.nudge * 1000);
  li.innerHTML = `
    <div class="name" title="${esc(s.name)}">${esc(s.name)}</div>
    <div class="head">
      <button class="iconbtn" data-act="up" aria-label="Play this song earlier" ${i ? "" : "disabled"}>${icon("up")}</button>
      <button class="iconbtn" data-act="down" aria-label="Play this song later" ${i < app.songs.length - 1 ? "" : "disabled"}>${icon("down")}</button>
      <button class="iconbtn" data-act="remove" aria-label="Remove ${esc(s.name)}">${icon("x")}</button>
    </div>
    <div class="meta">${fmt(s.buffer.duration)} · <b>${sb.bpm.toFixed(0)} BPM</b> · ${s.manual ? '<span class="tapped">tapped by you</span>' : "found automatically"}</div>
    <canvas class="wave" height="80" aria-label="Waveform with bar lines. Click to listen from there."></canvas>
    <div class="ctrl">
      <button class="btn secondary small" data-act="listen">${icon("play")}Check the beat</button>
      <button class="btn secondary small" data-act="tap" aria-keyshortcuts="T">Tap the beat</button>
      <label>Nudge <input type="range" min="-150" max="150" step="5" value="${ms}" data-act="nudge" aria-label="Nudge the beat in milliseconds"></label>
      <span class="nudgev">${ms >= 0 ? "+" : "−"}${Math.abs(ms)} ms</span>
      ${s.manual || s.nudge ? '<button class="textbtn" data-act="auto">Back to automatic</button>' : ""}
    </div>`;
  requestAnimationFrame(() => drawWave(li.querySelector("canvas.wave"), s));
  return li;
}
function drawWave(c, s, playhead = -1) {
  if (!c || !s) return;
  const w = c.clientWidth * devicePixelRatio | 0, h = c.height;
  if (!w) return;
  c.width = w;
  const g = c.getContext("2d"), dur = s.buffer.duration;
  g.clearRect(0, 0, w, h);
  g.fillStyle = "#f4f6f8"; g.fillRect(0, 0, w, h);
  const pk = s.peaks;
  g.fillStyle = "#c3c7cc";
  for (let x = 0; x < w; x++) { const v = pk[Math.floor(x / w * pk.length)] || 0; const hh = Math.max(1, v * h * 0.85); g.fillRect(x, (h - hh) / 2, 1, hh); }
  const { beats, barPhase } = songBeats(s);
  const pxPerBeat = w / Math.max(1, beats.length);
  beats.forEach((t, k) => {
    const bar = (k - barPhase) % 4 === 0;
    if (!bar && pxPerBeat < 6) return;
    g.fillStyle = bar ? ACCENT : ACCENT + "55";
    g.fillRect(Math.round(t / dur * w), bar ? 0 : h * 0.3, devicePixelRatio, bar ? h : h * 0.4);
  });
  if (playhead >= 0) { g.fillStyle = "#131416"; g.fillRect(Math.round(playhead / dur * w) - 1, 0, 2 * devicePixelRatio, h); }
}

// "check the beat": play the song with a click on every beat (higher click on the bar)
const check = { song: null, src: null, clicks: [], startedAt: 0, from: 0, timer: 0, raf: 0, taps: [] };
function stopCheck() {
  if (!check.song) return;
  clearInterval(check.timer); cancelAnimationFrame(check.raf);
  try { check.src.stop(); } catch {}
  check.clicks.forEach(o => { try { o.stop(); } catch {} });
  const li = songsEl.querySelector(`[data-id="${check.song.id}"]`);
  if (li) { li.querySelector('[data-act=listen]').innerHTML = `${icon("play")}Check the beat`; li.querySelector('[data-act=tap]').classList.remove("tapping"); drawWave(li.querySelector("canvas.wave"), check.song); }
  check.song = null; check.clicks = [];
}
async function startCheck(s, from) {
  stopCheck(); player.playing && player.pause();
  const ac = audioContext(); if (ac.state !== "running") await ac.resume();
  check.song = s; check.from = from; check.taps = [];
  const src = ac.createBufferSource(); src.buffer = s.buffer;
  const g = ac.createGain(); g.gain.value = Math.min(1, s.gain * 1.2); src.connect(g).connect(ac.destination);
  check.startedAt = ac.currentTime + 0.05 - from;
  src.start(ac.currentTime + 0.05, from); src.onended = () => { if (check.src === src) stopCheck(); };
  check.src = src;
  let next = 0;
  const schedule = () => {
    const { beats, barPhase } = songBeats(s);
    const now = ac.currentTime - check.startedAt;
    while (next < beats.length && beats[next] < now + 0.4) {
      const bt = beats[next];
      if (bt >= now - 0.01) {
        const o = ac.createOscillator(), eg = ac.createGain();
        const bar = (next - barPhase) % 4 === 0;
        o.frequency.value = bar ? 1760 : 1175;
        const at = check.startedAt + bt;
        eg.gain.setValueAtTime(0.0001, at); eg.gain.exponentialRampToValueAtTime(bar ? 0.5 : 0.28, at + 0.002); eg.gain.exponentialRampToValueAtTime(0.0001, at + 0.06);
        o.connect(eg).connect(ac.destination); o.start(at); o.stop(at + 0.08);
        check.clicks.push(o); if (check.clicks.length > 40) check.clicks.shift();
      }
      next++;
    }
  };
  check.reschedule = () => { const { beats } = songBeats(s); const now = ac.currentTime - check.startedAt; next = beats.findIndex(b => b > now + 0.4); if (next < 0) next = beats.length; };
  next = songBeats(s).beats.findIndex(b => b >= from); if (next < 0) next = 0;
  schedule(); check.timer = setInterval(schedule, 100);
  const li = songsEl.querySelector(`[data-id="${s.id}"]`);
  li.querySelector('[data-act=listen]').innerHTML = `${icon("pause")}Stop`;
  li.querySelector('[data-act=tap]').classList.add("tapping");
  const c = li.querySelector("canvas.wave");
  const loop = () => { if (check.song !== s) return; drawWave(c, s, ac.currentTime - check.startedAt); check.raf = requestAnimationFrame(loop); };
  loop();
}
function tap() {
  const s = check.song; if (!s) return;
  const ac = audioContext();
  const t = ac.currentTime - check.startedAt - (ac.outputLatency || 0);
  if (check.taps.length && t - check.taps[check.taps.length - 1] > 2.5) check.taps = [];
  check.taps.push(t);
  const btn = songsEl.querySelector(`[data-id="${s.id}"] [data-act=tap]`);
  btn?.classList.remove("live"); void btn?.offsetWidth; btn?.classList.add("live");
  const r = tapTempo(check.taps.slice(-12));
  if (r && check.taps.length >= 6) {
    s.manual = r; s.nudge = 0;
    if (btn) btn.textContent = `Got it: ${r.bpm.toFixed(0)} BPM`;
    clearTimeout(tap.t); tap.t = setTimeout(() => { const keep = check.song; const at = audioContext().currentTime - check.startedAt; renderSongs(); remix(); if (keep) startCheck(keep, at); }, 1600);
  } else if (btn) btn.textContent = `Keep tapping… ${check.taps.length}`;
}
songsEl.addEventListener("click", e => {
  const b = e.target.closest("[data-act]"), li = e.target.closest(".song"); if (!li) return;
  const i = app.songs.findIndex(s => s.id === li.dataset.id), s = app.songs[i];
  if (e.target.matches("canvas.wave")) {
    const r = e.target.getBoundingClientRect();
    return startCheck(s, (e.clientX - r.left) / r.width * s.buffer.duration);
  }
  if (!b) return;
  const act = b.dataset.act;
  if (act === "listen") return check.song === s ? stopCheck() : startCheck(s, Math.min(s.buffer.duration * 0.3, 45));
  if (act === "tap") { if (check.song !== s) startCheck(s, Math.min(s.buffer.duration * 0.3, 45)); else tap(); return; }
  if (act === "auto") { s.manual = null; s.nudge = 0; renderSongs(); remix(); return; }
  stopCheck();
  if (act === "remove") app.songs.splice(i, 1);
  if (act === "up" && i > 0) [app.songs[i - 1], app.songs[i]] = [app.songs[i], app.songs[i - 1]];
  if (act === "down" && i < app.songs.length - 1) [app.songs[i + 1], app.songs[i]] = [app.songs[i], app.songs[i + 1]];
  renderSongs(); remix();
});
songsEl.addEventListener("input", e => {
  if (e.target.dataset.act !== "nudge") return;
  const li = e.target.closest(".song"), s = app.songs.find(x => x.id === li.dataset.id);
  s.nudge = +e.target.value / 1000;
  const ms = Math.round(s.nudge * 1000);
  li.querySelector(".nudgev").textContent = `${ms >= 0 ? "+" : "−"}${Math.abs(ms)} ms`;
  if (check.song === s) check.reschedule(); else drawWave(li.querySelector("canvas.wave"), s);
});
songsEl.addEventListener("change", e => { if (e.target.dataset.act === "nudge") { const keep = check.song; const at = keep ? audioContext().currentTime - check.startedAt : 0; renderSongs(); remix(); if (keep) startCheck(keep, at); } });
document.addEventListener("keydown", e => {
  if (e.target.matches("input, textarea, select") || document.querySelector("dialog[open]")) return;
  if ((e.key === "t" || e.key === "T") && check.song) { e.preventDefault(); tap(); }
  if (e.key === " " && !check.song && !$("play").disabled && !e.target.closest("button, .slide, [role=tab]")) { e.preventDefault(); togglePlay(); }
});

// ------------------------------------------------------------------ look
document.querySelectorAll('input[name=preset]').forEach(r => r.addEventListener("change", () => { app.style.preset = r.value; replan(); }));
const PACE_HINT = { auto: "Auto fits all your photos to the music.", 1: "A new photo on every beat.", 2: "A new photo every second beat.", 4: "A new photo every bar (4 beats).", 8: "A new photo every 2 bars (8 beats)." };
document.querySelectorAll('input[name=pace]').forEach(r => r.addEventListener("change", () => { app.style.pace = r.value; $("paceHint").textContent = PACE_HINT[r.value]; replan(); }));
$("transSpeed").addEventListener("input", e => {
  app.style.transSpeed = +e.target.value;
  e.target.setAttribute("aria-valuetext", +e.target.value < 1 ? "Quicker" : +e.target.value > 1 ? "Smoother" : "Normal");
  replan();
});
// Bold Pop's colour fields: the chosen title colour first, then the others (never the off-white)
function setPalette() { app.style.palette = [app.style.accent, ...ACCENTS.filter(c => c !== app.style.accent)].filter(c => c !== "#f3f0e8"); }
setPalette();
for (const k of ["title", "subtitle", "endText"]) $(k).addEventListener("input", e => { app.style[k] = e.target.value.trim(); replan(); });
$("swatches").replaceChildren(...ACCENTS.map(c => {
  const b = document.createElement("button"); b.style.background = c;
  b.setAttribute("aria-label", "Title colour " + c); b.setAttribute("aria-pressed", c === app.style.accent);
  b.onclick = () => { app.style.accent = c; setPalette(); $("swatches").querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", x === b)); replan(); };
  return b;
}));
$("reshuffle").addEventListener("click", () => { app.style.seed++; if (app.order === "shuffle") { sortPhotos(); renderPhotos(); } replan(); });

// ------------------------------------------------------------------ player
function togglePlay() { stopCheck(); player.playing ? player.pause() : player.play(); }
$("play").addEventListener("click", togglePlay);
for (const id of ["fullscreen", "fullscreen2"]) $(id).addEventListener("click", () => { stopCheck(); player.fullscreenLoop($("stage")); });
let lastPlaying = null, lastShot = -1;
function onTime(t, playing) {
  if (playing !== lastPlaying) {
    lastPlaying = playing;
    $("play").innerHTML = icon(playing ? "pause" : "play");
    $("play").setAttribute("aria-label", playing ? "Pause" : "Play");
  }
  $("time").innerHTML = `<b>${fmt(t)}</b> / ${fmt(app.mix?.duration || 0)}`;
  drawPlayhead(t, playing);
  // mark the photo on screen in the Photos tab
  if (app.plan?.shots.length) {
    const si = shotIndexAt(app.plan, t);
    if (si !== lastShot) {
      lastShot = si;
      slidesEl.querySelectorAll(".current").forEach(x => x.classList.remove("current"));
      for (const i of app.plan.shots[si].items) slidesEl.children[i]?.classList.add("current");
    }
  }
}
new ResizeObserver(([e]) => {
  const c = $("preview"), w = Math.min(1920, Math.round(e.contentRect.width * devicePixelRatio));
  if (w && c.width !== w && !document.fullscreenElement) { c.width = w; c.height = Math.round(w * 9 / 16); if (!player.playing) primeAndDraw(player.pos); }
}).observe($("stage"));
new ResizeObserver(() => { drawStrip(); drawPlayhead(player.time(), player.playing); }).observe($("stripWrap"));
document.addEventListener("fullscreenchange", () => {
  const c = $("preview");
  if (document.fullscreenElement) { c.width = Math.min(1920, screen.width * devicePixelRatio); c.height = Math.round(c.width * 9 / 16); }
  else { const w = Math.round($("stage").clientWidth * devicePixelRatio); c.width = w; c.height = Math.round(w * 9 / 16); player.draw(); }
});

// ------------------------------------------------------------------ the edit strip: every photo laid on the music
const tl = $("timeline"), stripWrap = $("stripWrap");
let STRIP_H = 112, LANE = {};
let stripBase = null, stripW = 0, waveCache = null;
function drawStrip() {
  stripWrap.dataset.empty = app.mix ? "false" : "true";
  if (!app.mix) { stripBase = null; return; }
  const avail = stripWrap.clientWidth - 2;
  if (avail <= 0) return;
  // the strip takes the canvas's spare height (112-168px): taller thumbnails, never a blank band
  STRIP_H = Math.max(112, Math.min(168, stripWrap.clientHeight));
  LANE = { label: [4, 20], thumb: [22, STRIP_H - 42], wave: [STRIP_H - 38, STRIP_H - 4] };
  const dpr = devicePixelRatio || 1;
  const shots = app.plan?.shots || [];
  stripW = Math.max(avail, shots.length * 22);              // long shows scroll sideways instead of turning into slivers
  tl.style.width = stripW + "px"; tl.style.height = STRIP_H + "px";
  tl.width = Math.round(stripW * dpr); tl.height = STRIP_H * dpr;
  const g = tl.getContext("2d", { willReadFrequently: true });
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = "#fff"; g.fillRect(0, 0, stripW, STRIP_H);
  g.font = `500 12px "Work Sans", sans-serif`; g.textBaseline = "middle";
  if (!app.mix) { stripBase = null; return; }
  const d = app.mix.duration, X = t => t / d * stripW;
  // waveform (grey) with the bar lines
  if (!waveCache || waveCache.w !== Math.round(stripW)) {
    const L = app.mix.buffer.getChannelData(0), cols = Math.round(stripW), step = L.length / cols, pk = new Float32Array(cols);
    for (let x = 0; x < cols; x++) { let m = 0; const a = Math.floor(x * step), b = Math.floor((x + 1) * step); for (let i = a; i < b; i += 48) { const v = Math.abs(L[i]); if (v > m) m = v; } pk[x] = m; }
    let mx = 0; for (const v of pk) mx = Math.max(mx, v); waveCache = { w: cols, pk, mx: mx || 1 };
  }
  const [w0, w1] = LANE.wave, wm = (w0 + w1) / 2, wh = w1 - w0;
  g.fillStyle = "#d3d6da";
  waveCache.pk.forEach((v, x) => { const h = Math.max(1, v / waveCache.mx * wh); g.fillRect(x, wm - h / 2, 1, h); });
  g.fillStyle = "#b9bdc2";
  for (const b of app.mix.beats) if (b.bar) g.fillRect(Math.round(X(b.t)), w0, 1, wh);
  // song names over their part of the strip
  app.mix.starts.forEach((st, k) => {
    const x0 = X(st), x1 = k + 1 < app.mix.starts.length ? X(app.mix.starts[k + 1]) : stripW;
    if (k) { g.fillStyle = "#e8eaec"; g.fillRect(Math.round(x0), 0, 1, STRIP_H); }
    g.save(); g.beginPath(); g.rect(x0, 0, x1 - x0 - 8, LANE.thumb[0]); g.clip();
    g.fillStyle = "#5d5f60"; g.fillText(app.songs[k]?.name || "", x0 + 6, (LANE.label[0] + LANE.label[1]) / 2 + 1);
    g.restore();
  });
  // one tile per shot, between its cuts
  const [t0, t1] = LANE.thumb, th = t1 - t0;
  for (const s of shots) {
    const x0 = Math.round(X(s.t0)), x1 = Math.round(X(s.t1)), w = Math.max(1, x1 - x0 - 2);
    g.save(); g.beginPath(); g.rect(x0 + 1, t0, w, th); g.clip();
    const n = s.items.length;
    s.items.forEach((pi, j) => {
      const p = app.photos[pi]; if (!p) return;
      const sx = x0 + 1 + j * w / n, sw = w / n;
      const sc = Math.max(sw / p.thumb.width, th / p.thumb.height);
      g.drawImage(p.thumb, sx + (sw - p.thumb.width * sc) / 2, t0 + (th - p.thumb.height * sc) / 2, p.thumb.width * sc, p.thumb.height * sc);
    });
    if (s.kind === "title" || s.kind === "end") {
      g.fillStyle = "rgba(16,17,19,.62)"; g.fillRect(x0 + 1, t0, w, th);
      if (w > 34) { g.fillStyle = "#fff"; g.fillText(s.kind === "title" ? "Title" : "End", x0 + 7, t0 + th / 2); }
    }
    g.restore();
  }
  // the cuts, in the tool's paint, running down onto the music so each one is seen landing on a beat
  g.fillStyle = ACCENT;
  for (const s of shots.slice(1)) g.fillRect(Math.round(X(s.t0)) - 1, t0, 2, w1 - t0);
  stripBase = g.getImageData(0, 0, tl.width, tl.height);
}
function drawPlayhead(t, playing) {
  if (!stripBase) return;
  const g = tl.getContext("2d"); g.setTransform(1, 0, 0, 1, 0, 0); g.putImageData(stripBase, 0, 0);
  if (!app.mix) return;
  const dpr = devicePixelRatio || 1, d = app.mix.duration, X = v => v / d * stripW;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (app.plan?.shots.length) {
    const s = app.plan.shots[shotIndexAt(app.plan, t)];
    g.strokeStyle = "#131416"; g.lineWidth = 2;
    g.strokeRect(Math.round(X(s.t0)) + 1, LANE.thumb[0] + 1, Math.max(2, Math.round(X(s.t1)) - Math.round(X(s.t0)) - 2), LANE.thumb[1] - LANE.thumb[0] - 2);
  }
  const x = X(t);
  g.fillStyle = "#131416"; g.fillRect(Math.round(x) - 1, 0, 2, STRIP_H);
  if (playing && stripW > stripWrap.clientWidth) {           // keep the playhead in view on long shows
    const left = stripWrap.scrollLeft, vw = stripWrap.clientWidth;
    if (x < left + 40 || x > left + vw - 80) stripWrap.scrollLeft = Math.max(0, x - vw * 0.3);
  }
}
let scrubbing = false;
const scrubTo = e => {
  if (!app.mix) return;
  const r = tl.getBoundingClientRect();
  player.seek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * app.mix.duration);
  if (!player.playing) primeAndDraw(player.pos);
};
tl.addEventListener("pointerdown", e => { scrubbing = true; tl.setPointerCapture(e.pointerId); scrubTo(e); });
tl.addEventListener("pointermove", e => scrubbing && scrubTo(e));
tl.addEventListener("pointerup", () => scrubbing = false);

// ------------------------------------------------------------------ export
const exDlg = $("exportDlg");
let exportAbort = null;
$("export").addEventListener("click", () => {
  stopCheck(); player.playing && player.pause();
  const d = app.mix.duration, mb = (8_000_000 + 192_000) * d / 8 / 1e6;
  $("exSummary").innerHTML = [["File", esc(fileName())], ["Size", "1920 × 1080, 30 fps"], ["Length", fmt(d)], ["About", `${Math.max(1, Math.round(mb))} MB`]]
    .map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
  $("exForm").hidden = false; $("exRun").hidden = true;
  $("exStart").disabled = !$("consent").checked;
  exDlg.showModal();
});
$("consent").addEventListener("change", e => { $("exStart").disabled = !e.target.checked; });
$("exClose").addEventListener("click", () => exDlg.close());
exDlg.addEventListener("cancel", e => { if (exportAbort) e.preventDefault(); });   // Esc doesn't drop a running export
$("exStart").addEventListener("click", async () => {
  const prog = $("exportProgress");
  $("exForm").hidden = true; $("exRun").hidden = false; $("cancelExport").hidden = false; $("exDone").hidden = true;
  exportAbort = new AbortController();
  app.exporting = { frac: 0 }; updateStatus();
  setProgress(prog, 0, "Starting…");
  try {
    await document.fonts.ready;
    const r = await exportMp4(app, { fileName: fileName(), signal: exportAbort.signal,
      onProgress: (f, eta) => {
        app.exporting = { frac: f }; updateStatus();
        setProgress(prog, f, `Making the video: ${Math.round(f * 100)}%` + (f > 0.02 && f < 1 ? `, about ${fmtLong(eta)} left` : ""));
      } });
    setProgress(prog, 1, `Saved. It took ${fmtLong(r.seconds)}.` + (r.audio ? "" : " This browser couldn't add the sound."));
  } catch (e) {
    if (e.name === "AbortError") setProgress(prog, 0, exportAbort?.signal.aborted ? "Export stopped. Nothing was saved." : "No file chosen, so nothing was saved.");
    else { console.error(e); setProgress(prog, 0, "Export failed: " + e.message); }
  } finally {
    exportAbort = null; app.exporting = null; updateStatus();
    $("cancelExport").hidden = true; $("exDone").hidden = false; $("exDone").focus();
  }
});
$("cancelExport").addEventListener("click", () => exportAbort?.abort());
$("exDone").addEventListener("click", () => exDlg.close());
function fileName() { return (app.style.title || "Slideshow").replace(/[\\/:*?"<>|]+/g, "").trim() + ".mp4"; }
canExport().then(r => { $("exinfo").textContent = !r.ok ? r.why : !r.audio ? "This browser can't add sound to the video. Use Chrome or Edge." : ""; });

// ------------------------------------------------------------------ drop anywhere, and the pickers
function wireZone(el) {
  el.addEventListener("dragover", e => { if (dragFrom >= 0) return; e.preventDefault(); el.classList.add("drag"); });
  el.addEventListener("dragleave", () => el.classList.remove("drag"));
  el.addEventListener("drop", async e => { if (dragFrom >= 0) return; e.preventDefault(); e.stopPropagation(); el.classList.remove("drag"); document.body.classList.remove("dragging"); dragDepth = 0; await addFiles(await filesFromDrop(e.dataTransfer)); });
}
wireZone($("photoDrop")); wireZone($("musicDrop"));
let dragDepth = 0;
addEventListener("dragenter", e => { if (dragFrom >= 0 || !e.dataTransfer.types.includes("Files")) return; dragDepth++; document.body.classList.add("dragging"); });
addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove("dragging"); } });
addEventListener("dragover", e => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); });
addEventListener("drop", async e => { e.preventDefault(); dragDepth = 0; document.body.classList.remove("dragging"); if (dragFrom >= 0) return; await addFiles(await filesFromDrop(e.dataTransfer)); });
for (const id of ["photoFolder", "photoFolder2", "photoFiles", "photoMore", "musicFiles", "musicFilesFR", "musicMore"])
  $(id).addEventListener("change", async e => { const f = [...e.target.files]; e.target.value = ""; await addFiles(f); });

// ------------------------------------------------------------------ privacy note and the free song
$("privacyBtn").addEventListener("click", () => $("privacyDlg").showModal());
$("privacyClose").addEventListener("click", () => $("privacyDlg").close());
const FREE_SONG = "music/wanderlust-groove.mp3";
document.querySelectorAll(".freeSong").forEach(b => b.addEventListener("click", async () => {
  b.disabled = true;
  try {
    const blob = await (await fetch(FREE_SONG)).blob();     // a file of this site, so nothing leaves the computer
    await addFiles([new File([blob], "Wanderlust Groove.mp3", { type: "audio/mpeg" })]);
  } catch (e) { console.error(e); toastNote("Couldn't load the free song. Check the connection and try again."); }
  finally { b.disabled = false; }
}));

// ------------------------------------------------------------------ small helpers
function setProgress(el, f, text) { el.querySelector("i").style.width = (f * 100).toFixed(1) + "%"; el.querySelector("span").textContent = text; }
function fmt(s) { s = Math.max(0, s); const m = Math.floor(s / 60), r = Math.floor(s % 60); return `${m}:${r < 10 ? "0" : ""}${r}`; }
function fmtLong(s) { s = Math.round(s); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function toastNote(msg) { photoNotes = [...photoNotes, msg]; updateStatus(); }

document.fonts.load('800 100px "Bricolage Grotesque"'); document.fonts.load('500 40px "Work Sans"');
updateStatus(); drawStrip();
window.__app = app;   // handy for testing in the console


